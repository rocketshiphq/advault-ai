import io
from pathlib import Path
from unittest import mock

from advault import auth, media, service, store, transcribe
from main import app


def test_manual_upload_preserves_board_and_authors_new_ad():
    user = {"uid": "u", "email": "tester@example.com"}
    contents = b"\x89PNG\r\n\x1a\n" + b"example"

    def post(client):
        return client.post("/api/ads/upload", headers={"Authorization": "Bearer token"}, data={
            "file": (io.BytesIO(contents), "creative.png"),
            "title": "Creative", "brand": "Test brand", "boardId": "b1",
            "uploadId": "a" * 32,
        })

    def upload_file(_, path, dest, ctype, **options):
        assert Path(path).read_bytes() == contents
        assert dest.endswith('/i0.png') and ctype == 'image/png'
        assert options['create_only'] is True
        return {"url": "https://example.com/a.png"}

    with app.test_client() as client, mock.patch.object(auth, "check_token", return_value=user), \
            mock.patch.object(store, "get_node", return_value={"type": "board"}), \
            mock.patch.object(store, "get_ad", side_effect=[None, {"key": "prior", "brand": {}}]), \
            mock.patch.object(service, "bucket"), \
            mock.patch.object(media, "upload_file", side_effect=upload_file) as upload, \
            mock.patch.object(store, "save_ad", side_effect=lambda rec, *_, **kw: (rec, True)) as save:
        res = post(client)
        assert res.status_code == 201
        ad = res.json["ad"]
        assert ad["key"].startswith("manual_")
        assert ad["brand"]["name"] == "Test brand"
        assert ad["text"]["title"] == "Creative"
        assert ad["thumbnail"] == "https://example.com/a.png"
        assert save.call_args.args[1:3] == (user, ["b1"])
        assert post(client).status_code == 200
        upload.assert_called_once()


def test_manual_upload_rejects_unverified_bytes_and_requires_sign_in():
    with app.test_client() as client, mock.patch.object(auth, "check_token", return_value={"uid": "u"}), \
            mock.patch.object(media, "upload_file") as upload:
        assert client.post("/api/ads/upload").status_code == 401
        res = client.post("/api/ads/upload", headers={"Authorization": "Bearer token"}, data={
            "file": (io.BytesIO(b"<svg><script/></svg>"), "fake.png"),
            "title": "Creative", "uploadId": "a" * 32,
        })
        assert res.status_code == 400
        upload.assert_not_called()


def test_manual_video_is_created_with_pending_transcript():
    user = {"uid": "u", "email": "tester@example.com"}
    with mock.patch.object(store, "get_ad", return_value=None), mock.patch.object(service, "bucket"), \
            mock.patch.object(media, "upload_file", return_value={"url": "https://example.com/a.mp4"}), \
            mock.patch.object(store, "save_ad", side_effect=lambda rec, *_, **kw: (rec, True)), \
            mock.patch.object(transcribe, "enqueue") as enqueue:
        source = io.BytesIO(b"\x00\x00\x00\x18ftypmp42")
        ad, created = service.save_upload(source, "Video", "", "a" * 32, [], user, 1024)
        assert created and ad["format"] == "video"
        assert ad["transcript"]["status"] == "pending"
        enqueue.assert_called_once_with(ad["key"])
