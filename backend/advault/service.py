"""Save pipeline shared by the API and the importer: normalise -> re-host media -> store."""
from __future__ import annotations

import hashlib
import json
import os
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from typing import BinaryIO

from google.cloud import storage as gcs

from . import media, store, transcribe
from .normalize import empty_record, normalize

_bucket = None
_rehosts = ThreadPoolExecutor(max_workers=media.TRANSFER_CONCURRENCY, thread_name_prefix="media-rehost")


def bucket():
    global _bucket
    if _bucket is None:
        _bucket = gcs.Client(project=store.PROJECT).bucket(media.BUCKET)
    return _bucket


def derive(doc: dict) -> dict:
    """Fill thumbnail, avatar and per-video poster URLs from hosted media."""
    items = doc.get("media", [])
    by_id = {m["id"]: m for m in items}
    for m in items:
        if m.get("kind") == "video":
            poster = next((p for p in items if p.get("posterOf") == m["id"] and p.get("status") == "hosted"), None)
            m["poster"] = poster["url"] if poster else None
    av = by_id.get("avatar")
    doc.setdefault("brand", {})["avatarUrl"] = av["url"] if av and av.get("status") == "hosted" else ""
    thumb = ""
    for m in items:
        if m.get("status") != "hosted" or m["kind"] == "avatar":
            continue
        if m["kind"] == "video" and m.get("poster"):
            thumb = m["poster"]
            break
        if m["kind"] in ("image", "poster"):
            thumb = m["url"]
            break
    doc["thumbnail"] = thumb
    hosted = [m for m in items if m["kind"] in ("video", "image") and m.get("status") == "hosted"]
    doc["mediaStatus"] = "hosted" if items and all(m.get("status") == "hosted" for m in items if m["kind"] != "avatar") else ("partial" if hosted else "failed")
    return doc


def save(platform: str, payload: dict, board_ids: list[str], user: dict, referer: str | None = None,
         extra_hosts: tuple[str, ...] = (), raw_for_storage=None) -> dict:
    return save_record(normalize(platform, payload), payload if raw_for_storage is None else raw_for_storage,
                       board_ids, user, referer, extra_hosts)


def save_record(rec: dict, raw, board_ids: list[str], user: dict, referer: str | None = None,
                extra_hosts: tuple[str, ...] = (), saved_at=None, favorited_by: list[str] | None = None,
                *, auto_transcribe: bool = True, preserve_existing: bool = False) -> dict:
    key = rec["key"]
    existing = store.get_ad(key)

    if preserve_existing and existing and not existing.get("deleted"):
        doc, created = store.save_ad(existing, user, board_ids, None, preserve_existing=True)
        return {"key": key, "created": created, "ad": store.public_ad(doc, user), "failed": []}

    raw_path = f"ads/{key}/discover.json" if preserve_existing else f"ads/{key}/raw.json"
    bucket().blob(raw_path).upload_from_string(json.dumps(raw), content_type="application/json")

    # Reuse files already hosted for the same source (matched by URL path, not position).
    rec["media"] = store.merge_media(rec["media"], (existing or {}).get("media", []))
    todo = [m for m in rec["media"] if m.get("status") != "hosted"]
    t0 = time.time()
    done = _rehosts.map(lambda m: media.rehost_item(bucket(), key, m, extra_hosts, referer), todo)
    done_by_id = {m["id"]: m for m in done}
    rec["media"] = [m if m.get("status") == "hosted" else done_by_id[m["id"]] for m in rec["media"]]
    rec["rehostSeconds"] = round(time.time() - t0, 2)
    derive(rec)
    has_video = any(m["kind"] == "video" and m.get("status") == "hosted" for m in rec["media"])
    doc, created = store.save_ad(rec, user, board_ids, raw_path, saved_at=saved_at, favorited_by=favorited_by,
                                 preserve_existing=preserve_existing)
    if auto_transcribe and has_video and (doc.get("transcript") or {}).get("status") not in ("done", "no_speech", "no_audio", "running"):
        doc = store.update_ad(key, {"transcript": {"status": "pending", "queuedAt": time.time()}})
        transcribe.enqueue(key)
    return {"key": key, "created": created, "ad": store.public_ad(doc, user),
            "failed": [{"id": m["id"], "kind": m["kind"], "sources": m.get("pendingSources", [])}
                       for m in doc["media"] if m.get("status") == "failed"]}


def save_upload(source: BinaryIO, title: str, brand: str, upload_id: str, boards: list[str], user: dict,
                max_bytes: int) -> tuple[dict, bool]:
    """Save a local file once per submission while the caller holds a transfer slot."""
    ctype = media.sniff_type(source.read(32), "")
    if ctype not in media.EXT_BY_TYPE or ctype == "image/heic":
        raise ValueError("Choose a JPG, PNG, WebP, GIF, AVIF, MP4, WebM or MOV file")
    source.seek(0)
    digest = hashlib.sha256()

    def chunks():
        for chunk in iter(lambda: source.read(media.CHUNK_BYTES), b""):
            digest.update(chunk)
            yield chunk

    kind = ctype.split("/", 1)[0]
    mid = "v0" if kind == "video" else "i0"
    with tempfile.TemporaryDirectory(prefix="advault-manual-") as tmp:
        path = os.path.join(tmp, "media")
        with open(path, "wb") as file:
            media.copy_stream(chunks(), file, max_bytes)
        identity = json.dumps([user["uid"], upload_id, title, brand, boards, digest.hexdigest()])
        rec = empty_record("manual", hashlib.sha256(identity.encode()).hexdigest()[:32])
        key = rec["key"]
        previous = store.get_ad(key)
        if previous:
            return store.public_ad(previous, user), False
        dest = f"ads/{key}/{mid}{media.ext_for(ctype)}"
        hosted = media.upload_file(bucket(), path, dest, ctype, cache="private, max-age=0", create_only=True)

    rec.update(source="manual_upload", format=kind, media=[{
        **hosted, "id": mid, "kind": kind, "role": "main", "status": "hosted",
        "source": "manual-upload", "uploadedBy": user["email"],
    }])
    rec["brand"]["name"] = brand
    rec["text"]["title"] = title
    if kind == "video":
        rec["transcript"] = {"status": "pending", "queuedAt": time.time()}
    doc, created = store.save_ad(derive(rec), user, boards, None, create_only=True)
    if created and kind == "video":
        transcribe.enqueue(key)
    return store.public_ad(doc, user), created


def attach_upload(key: str, mid: str, source: BinaryIO, declared_type: str, user: dict) -> dict:
    """Extension fallback: the browser fetched a CDN file the server could not."""
    doc = store.get_ad(key)
    if not doc:
        raise KeyError(key)
    item = next((m for m in doc.get("media", []) if m["id"] == mid), None)
    if not item:
        raise KeyError(mid)
    if item.get("status") == "hosted":
        return store.public_ad(doc, user)
    with media.TRANSFER_SLOTS, tempfile.TemporaryDirectory(prefix="advault-attach-") as tmp:
        path = os.path.join(tmp, "media")
        with open(path, "w+b") as file:
            chunks = iter(lambda: source.read(media.CHUNK_BYTES), b"")
            if not media.copy_stream(chunks, file, media.ATTACH_MAX_BYTES):
                raise ValueError("Empty upload")
            file.seek(0)
            ctype = media.sniff_type(file.read(32), declared_type)
        if not media.matches_kind(item["kind"], ctype):
            raise ValueError(f"Upload does not match the {item['kind']} slot")
        hosted = media.upload_file(bucket(), path, media.object_name(key, mid, ctype), ctype, cache="private, max-age=0")
    new = {k: v for k, v in item.items() if k not in ("error", "pendingSources")}
    new.update(hosted, status="hosted", source="browser-upload", uploadedBy=user["email"])
    doc = store.set_media_item(key, new, derive=derive)
    if new["kind"] == "video" and (doc.get("transcript") or {}).get("status") not in ("done", "running", "pending"):
        doc = store.update_ad(key, {"transcript": {"status": "pending", "queuedAt": time.time()}})
        transcribe.enqueue(key)
    return store.public_ad(doc, user)
