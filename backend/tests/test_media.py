from unittest import mock

import pytest
import requests

from advault import media


def test_host_allowlist():
    with mock.patch("socket.getaddrinfo", return_value=[(None, None, None, None, ("157.240.1.1", 443))]):
        assert media.host_allowed("https://video.fbcn7-2.fna.fbcdn.net/o1/v/x.mp4?oe=1")
        assert media.host_allowed("https://p16-sign.tiktokcdn-us.com/a.jpeg")
        assert media.host_allowed("https://i.pinimg.com/originals/a.jpg")
        assert not media.host_allowed("http://video.fbcdn.net/x.mp4")          # not https
        assert not media.host_allowed("https://evil.com/fbcdn.net/x.mp4")
        assert not media.host_allowed("https://fbcdn.net.evil.com/x.mp4")
        assert not media.host_allowed("https://user:pw@video.fbcdn.net/x")
        assert not media.host_allowed("https://video.fbcdn.net:8443/x")
    assert media.host_allowed("https://storage.googleapis.com/example-public-media/a.mp4")
    assert not media.host_allowed("https://storage.googleapis.com/other-bucket/a.mp4")


def test_private_ip_rejected():
    with mock.patch("socket.getaddrinfo", return_value=[(None, None, None, None, ("10.0.0.5", 443))]):
        assert not media.host_allowed("https://scontent.fbcdn.net/a.jpg")


def test_sniff():
    assert media.sniff_type(b"\x00\x00\x00\x18ftypmp42" + b"\0" * 20, "text/html") == "video/mp4"
    assert media.sniff_type(b"\xff\xd8\xff\xe0" + b"\0" * 28, "") == "image/jpeg"
    assert media.sniff_type(b"RIFF\0\0\0\0WEBPVP8 " + b"\0" * 16, "") == "image/webp"
    assert media.sniff_type(b"<html>", "text/html") == "text/html"


def test_public_url_encodes_path():
    u = media.public_url("b", "ads/meta_1/v0.mp4", "tok")
    assert u == "https://firebasestorage.googleapis.com/v0/b/b/o/ads%2Fmeta_1%2Fv0.mp4?alt=media&token=tok"


def test_sniff_avif_is_image_not_mp4():
    assert media.sniff_type(b"\x00\x00\x00\x1cftypavif" + b"\0" * 20, "image/avif") == "image/avif"
    assert media.sniff_type(b"\x00\x00\x00\x1cftypisom" + b"\0" * 20, "") == "video/mp4"


def test_rehost_skips_a_thumbnail_served_in_place_of_a_video(monkeypatch):
    primary = "https://video.fbcdn.net/preferred.mp4"
    fallback = "https://video.fbcdn.net/alternate.mp4"
    item = {"id": "v0", "kind": "video", "sources": [primary, fallback]}
    download = mock.Mock(side_effect=["image/jpeg", "video/mp4"])
    upload = mock.Mock(return_value={"contentType": "video/mp4"})
    monkeypatch.setattr(media, "download", download)
    monkeypatch.setattr(media, "upload_file", upload)

    result = media.rehost_item(mock.Mock(), "meta_example", item)

    assert [call.args[0] for call in download.call_args_list] == [primary, fallback]
    upload.assert_called_once()
    assert upload.call_args.args[3] == "video/mp4"
    assert result["status"] == "hosted"
    assert result["source"] == fallback


@pytest.mark.parametrize("mid,kind,data,declared_type", [
    ("v0", "video", b"\x89PNG\r\n\x1a\nthumb", "video/mp4"),
    ("i0", "image", b"\x00\x00\x00\x1cftypisom", "image/png"),
])
def test_browser_upload_does_not_host_media_in_the_wrong_slot(monkeypatch, mid, kind, data, declared_type):
    import main
    from advault import auth, service, store, transcribe

    user = {"uid": "editor", "email": "editor@example.org"}
    monkeypatch.setattr(auth, "check_token", lambda token: user)
    monkeypatch.setattr(store, "get_ad", lambda key: {"media": [{"id": mid, "kind": kind, "status": "failed"}]})
    monkeypatch.setattr(service, "bucket", mock.Mock())
    monkeypatch.setattr(transcribe, "enqueue", mock.Mock())
    upload = mock.Mock(return_value={"url": "https://cdn.example/asset"})
    replace = mock.Mock(return_value={"media": [], "transcript": {"status": "done"}})
    monkeypatch.setattr(media, "upload_file", upload)
    monkeypatch.setattr(store, "set_media_item", replace)

    response = main.app.test_client().post(
        f"/api/ads/meta_example/media/{mid}", data=data,
        headers={"Authorization": "Bearer stub", "Content-Type": declared_type},
    )

    assert response.status_code == 400
    upload.assert_not_called()
    replace.assert_not_called()


def test_redirect_closes_without_reading_and_download_streams_bounded_file(monkeypatch, tmp_path):
    class MediaBody:
        def __init__(self, chunks):
            self.chunks = chunks
            self.reads = []
            self.closed = False

        def stream(self, count, decode_content):
            self.reads.append(count)
            yield from self.chunks

        def close(self):
            self.closed = True

    start = "https://i.pinimg.com/start.jpg"
    final = "https://i.pinimg.com/final.jpg"
    redirect = MediaBody([b"Moved"])
    picture = MediaBody([b"\xff\xd8\xffcover", b"layout"])

    def adapter_send(self, request, **kwargs):
        response = requests.Response()
        response.request = request
        response.url = request.url
        assert kwargs["stream"] is True
        assert request.headers["Accept-Encoding"] == "identity"
        if request.url == start:
            response.status_code = 302
            response.headers["Location"] = final
            response.raw = redirect
        else:
            assert request.url == final
            response.status_code = 200
            response.raw = picture
        return response

    monkeypatch.setattr(requests.adapters.HTTPAdapter, "send", adapter_send)
    monkeypatch.setattr(media, "host_allowed", lambda url, hosts: url in {start, final})
    path = tmp_path / "picture"
    assert media.download(start, path) == "image/jpeg"
    assert path.read_bytes() == b"\xff\xd8\xffcoverlayout"
    assert redirect.closed and redirect.reads == []
    assert picture.reads == [media.CHUNK_BYTES]

    monkeypatch.setattr(media, "MAX_BYTES", 10)
    with pytest.raises(media.MediaTooLarge):
        media.download(final, path)
    assert path.read_bytes() == b"\xff\xd8\xffcover"


def test_parallel_rehosts_and_browser_upload_share_transfer_slots(monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from io import BytesIO
    from pathlib import Path
    from threading import BoundedSemaphore, Event

    import main
    from advault import auth, service, store

    image = b"\x89PNG\r\n\x1a\n" + b"portrait"
    downloads_started = Event()
    finish_download = Event()
    upload_started = Event()
    attachment_lookup = Event()
    body_read = Event()
    temp_paths = []
    acquired_slots = BoundedSemaphore(1)

    class StorageBucket:
        def blob(self, name):
            return mock.Mock()

    def download(url, path, extra_hosts, referer):
        Path(path).write_bytes(image)
        downloads_started.set()
        assert finish_download.wait(4)
        return "image/png"

    def upload(bucket, path, dest, ctype, cache="public, max-age=31536000"):
        if cache == "private, max-age=0":
            upload_started.set()
        temp_paths.append(Path(path))
        assert temp_paths[-1].read_bytes() == image
        return {"path": dest, "url": "https://cdn.example/image.png", "contentType": ctype, "bytes": len(image)}

    def save_ad(rec, *args, **kwargs):
        return rec, True

    class UploadSource(BytesIO):
        def readinto(self, buffer):
            body_read.set()
            assert finish_download.is_set()
            return super().readinto(buffer)

    def post_attachment():
        with main.app.test_client() as client:
            return client.post("/api/ads/meta_example/media/i0", data=image,
                               environ_overrides={"wsgi.input": UploadSource(image)},
                               headers={"Authorization": "Bearer stub", "Content-Type": "image/png"})

    user = {"uid": "synthetic", "email": "fixture@example.org"}
    monkeypatch.setattr(auth, "check_token", lambda token: user)
    monkeypatch.setattr(service, "bucket", StorageBucket)
    monkeypatch.setattr(media, "TRANSFER_SLOTS", acquired_slots)
    monkeypatch.setattr(media, "download", download)
    monkeypatch.setattr(media, "upload_file", upload)
    def get_ad(key):
        if key != "meta_example":
            return None
        attachment_lookup.set()
        return {"media": [{"id": "i0", "kind": "image", "status": "failed"}]}

    monkeypatch.setattr(store, "get_ad", get_ad)
    monkeypatch.setattr(store, "public_ad", lambda doc, user: doc)
    monkeypatch.setattr(store, "save_ad", save_ad)
    monkeypatch.setattr(store, "set_media_item", lambda key, item, derive: {"media": [item]})
    rec = {"key": "meta_other", "media": [{"id": "i0", "kind": "image", "sources": ["https://assets.example/picture.png"]}]}
    with ThreadPoolExecutor(max_workers=2) as callers:
        save = callers.submit(service.save_record, rec, {}, [], user)
        try:
            assert downloads_started.wait(4)
            attachment = callers.submit(post_attachment)
            assert attachment_lookup.wait(4)
            assert not body_read.is_set() and not upload_started.is_set()
        finally:
            finish_download.set()
        assert save.result(timeout=4)["ad"]["media"][0]["status"] == "hosted"
        response = attachment.result(timeout=4)
        assert response.status_code == 200
        assert response.json["ad"]["media"][0]["source"] == "browser-upload"
    assert body_read.is_set() and upload_started.is_set()
    assert len(temp_paths) == 2 and all(not p.exists() for p in temp_paths)


def test_transcription_staging_uses_shared_slot_and_cleans_temp_file(monkeypatch):
    from contextlib import contextmanager
    from pathlib import Path
    from threading import BoundedSemaphore
    from types import SimpleNamespace

    from advault import transcribe

    source = b"\x00\x00\x00\x1cftypisom" + b"short silent sample"
    slot = BoundedSemaphore(1)
    paths = []

    @contextmanager
    def streamed(url, **kwargs):
        assert not slot.acquire(blocking=False)
        yield SimpleNamespace(iter_content=lambda chunksize: iter([source]))

    def ffmpeg(args, **kwargs):
        path = Path(args[args.index("-i") + 1])
        paths.append(path)
        assert path.read_bytes() == source
        assert not slot.acquire(blocking=False)
        return SimpleNamespace(returncode=0)

    monkeypatch.setattr(media, "TRANSFER_SLOTS", slot)
    monkeypatch.setattr(media, "stream_response", streamed)
    monkeypatch.setattr(transcribe.subprocess, "run", ffmpeg)
    assert transcribe.transcribe_url("https://cdn.example/clip.mp4")["status"] == "no_audio"
    assert len(paths) == 1 and not paths[0].exists()
    monkeypatch.setattr(transcribe, "MAX_INPUT_BYTES", len(source) - 1)
    assert transcribe.transcribe_url("https://cdn.example/clip.mp4")["status"] == "too_large"
    assert len(paths) == 1
    assert slot.acquire(blocking=False)
    slot.release()
