"""On-server video transcription with faster-whisper (open Whisper model, CPU, int8).

No paid API. The model is baked into the container image at build time. Jobs run on
one background worker thread per instance; Cloud Run is deployed with CPU always
allocated so work continues after the save response is sent. A sweeper re-queues
jobs that were left pending (for example when an instance was recycled).
"""
from __future__ import annotations

import logging
import os
import queue
import subprocess
import tempfile
import threading
import time

from . import media

log = logging.getLogger("advault.transcribe")
MODEL_NAME = os.environ.get("ADVAULT_WHISPER_MODEL", "small")
ENABLED = os.environ.get("ADVAULT_TRANSCRIBE", "1") == "1"
MAX_SECONDS = int(os.environ.get("ADVAULT_TRANSCRIBE_MAX_SECONDS", "300"))
MAX_INPUT_BYTES = 200 * 1024 * 1024

_q: queue.Queue = queue.Queue()
_queued: set[str] = set()
_model = None
_started = False
_lock = threading.Lock()


def _get_model():
    global _model
    if _model is None:
        from faster_whisper import WhisperModel
        _model = WhisperModel(MODEL_NAME, device="cpu", compute_type="int8", cpu_threads=os.cpu_count() or 2)
    return _model


def transcribe_url(url: str) -> dict:
    with media.TRANSFER_SLOTS, tempfile.TemporaryDirectory() as td:
        src = os.path.join(td, "in")
        try:
            with media.stream_response(
                url, timeout=(10, 120), allow_url=media.host_allowed
            ) as response, open(src, "wb") as file:
                media.copy_stream(response.iter_content(media.CHUNK_BYTES), file, MAX_INPUT_BYTES)
        except media.MediaTooLarge:
            return {"status": "too_large", "text": "", "segments": []}
        pcm = os.path.join(td, "a.f32")
        p = subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-y", "-i", src, "-t", str(MAX_SECONDS),
                            "-vn", "-ac", "1", "-ar", "16000", "-f", "f32le", "-acodec", "pcm_f32le", pcm],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if p.returncode != 0 or not os.path.exists(pcm) or os.path.getsize(pcm) < 16000 * 4 // 4:
            return {"status": "no_audio", "text": "", "segments": []}
        import numpy as np
        audio = np.fromfile(pcm, dtype=np.float32)
    # Pass decoded samples so faster-whisper never needs PyAV's decoder.
    segs, info = _get_model().transcribe(audio, vad_filter=True, beam_size=1)
    segments = [{"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip()} for s in segs]
    text = " ".join(s["text"] for s in segments).strip()
    return {"status": "done" if text else "no_speech", "text": text, "segments": segments[:400],
            "language": info.language, "languageProbability": round(info.language_probability, 3),
            "model": f"faster-whisper-{MODEL_NAME}"}


def _first_video(doc: dict) -> str | None:
    for m in doc.get("media", []):
        if m.get("kind") == "video" and m.get("status") == "hosted":
            return m["url"]
    return None


def _worker():
    from . import store
    while True:
        key = _q.get()
        try:
            doc = store.get_ad(key)
            url = doc and _first_video(doc)
            if not url:
                if doc:
                    store.update_ad(key, {"transcript": {"status": "no_video"}})
                continue
            if not _claim(store, key):  # another instance is already on it
                continue
            t0 = time.time()
            result = transcribe_url(url)
            result["seconds"] = round(time.time() - t0, 1)
            store.update_ad(key, {"transcript": result})
            log.info("transcribed %s in %.1fs (%s)", key, result["seconds"], result["status"])
        except Exception as e:  # keep the worker alive
            log.exception("transcription failed for %s", key)
            try:
                store.update_ad(key, {"transcript": {"status": "error", "error": str(e)[:300]}})
            except Exception:
                pass
        finally:
            with _lock:
                _queued.discard(key)
            _q.task_done()


def _claim(store, key: str) -> bool:
    """Atomically move pending/unset/stale -> running so only one instance transcribes."""
    now = time.time()
    claimed = {"ok": False}

    def fn(cur):
        # Firestore can retry this callback after another worker wins the claim.
        claimed["ok"] = False
        t = cur.get("transcript") or {}
        st = t.get("status")
        stale = st == "running" and now - (t.get("startedAt") or 0) > 1800
        if st in (None, "pending", "error") or stale:
            claimed["ok"] = True
            return {"transcript": {"status": "running", "startedAt": now}}
        return None

    store.modify_ad(key, fn)
    return claimed["ok"]


def enqueue(key: str) -> bool:
    global _started
    if not ENABLED:
        return False
    with _lock:
        if not _started:
            threading.Thread(target=_worker, daemon=True, name="transcriber").start()
            _started = True
        if key in _queued:
            return False
        _queued.add(key)
    _q.put(key)
    return True


def sweep(items):
    """Re-queue video ads whose transcript is missing or stuck. The worker claims each job
    in a transaction, so several instances sweeping at once never duplicate work."""
    now = time.time()
    for key, d in items:
        if d.get("deleted") or not _first_video(d):
            continue
        t = d.get("transcript") or {}
        st = t.get("status")
        stale_pending = st == "pending" and now - (t.get("queuedAt") or 0) > 600
        stuck = st == "running" and now - (t.get("startedAt") or 0) > 1800
        if st is None or stale_pending or stuck:
            enqueue(key)
