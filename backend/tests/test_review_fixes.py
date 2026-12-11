"""Regression tests for issues found in the independent review (2026-10-22)."""
import json
from pathlib import Path
from unittest import mock

import pytest

from advault import media, store
from advault.normalize import NormalizeError, normalize_canonical, normalize_meta, safe_url

FIX = json.loads((Path(__file__).parent / "fixtures" / "meta_ads.json").read_text())


def test_only_http_links_survive():
    assert safe_url("javascript:alert(1)") == ""
    assert safe_url("data:text/html,x") == ""
    assert safe_url(" https://x.com/a ") == "https://x.com/a"
    rec = normalize_canonical("linkedin", {"adId": "123", "url": "javascript:alert(1)",
                                           "text": {"landingUrl": "javascript:x"}, "brand": {"profileUrl": "vbscript:x"}})
    assert rec["url"] == "" and rec["text"]["landingUrl"] == "" and rec["brand"]["profileUrl"] == ""
    raw = json.loads(json.dumps(FIX["IMAGE"]))
    raw["snapshot"]["link_url"] = "javascript:alert(document.cookie)"
    assert normalize_meta(raw)["text"]["landingUrl"] == ""


def test_non_string_fields_do_not_break_records():
    raw = json.loads(json.dumps(FIX["IMAGE"]))
    raw["snapshot"]["title"] = {"text": "Hello"}
    raw["snapshot"]["caption"] = 12345
    raw["page_name"] = ["weird"]
    rec = normalize_meta(raw)
    assert rec["text"]["title"] == "Hello" and rec["text"]["caption"] == "12345"
    from advault.normalize import search_text
    assert isinstance(search_text(rec), str)


def test_ids_must_be_ascii_digits():
    raw = json.loads(json.dumps(FIX["IMAGE"]))
    raw["ad_archive_id"] = "١٢٣٤٥٦٧"  # Arabic-Indic digits pass str.isdigit()
    with pytest.raises(NormalizeError):
        normalize_meta(raw)
    raw["ad_archive_id"] = "1" * 40
    with pytest.raises(NormalizeError):
        normalize_meta(raw)


def test_extra_drops_nested_lists():
    rec = normalize_canonical("tiktok", {"adId": "1", "extra": {"a": [[1, 2], "x", {"y": 1}, 3]}})
    assert rec["extra"]["a"] == ["x", 3]


def test_media_merge_matches_by_source_not_position():
    old = [{"id": "v0", "kind": "video", "status": "hosted", "url": "U-A", "path": "p", "source": "https://video.xx.fbcdn.net/A.mp4?oe=1"},
           {"id": "v1", "kind": "video", "status": "hosted", "url": "U-B", "path": "q", "source": "https://video.xx.fbcdn.net/B.mp4?oe=1"}]
    new = [{"id": "v0", "kind": "video", "sources": ["https://video.yy.fbcdn.net/B.mp4?oe=2"]},   # reordered
           {"id": "v1", "kind": "video", "sources": ["https://video.yy.fbcdn.net/C.mp4?oe=2"]}]   # new creative
    out = store.merge_media(new, old)
    assert out[0]["url"] == "U-B" and out[0]["status"] == "hosted"
    assert out[1].get("status") != "hosted"


def test_ssrf_path_tricks_and_non_global_ips():
    with mock.patch.object(media, "ALLOWED_GCS_PREFIXES", ("/example-public-media/",)), mock.patch(
        "socket.getaddrinfo", return_value=[(None, None, None, None, ("142.250.72.14", 443))]
    ):
        assert not media.host_allowed("https://storage.googleapis.com/example-public-media/../other-bucket/x")
        assert not media.host_allowed("https://storage.googleapis.com/example-public-media/%2e%2e/other-bucket/x")
        assert media.host_allowed("https://storage.googleapis.com/example-public-media/a/b.mp4")
    with mock.patch("socket.getaddrinfo", return_value=[(None, None, None, None, ("100.64.1.2", 443))]):
        assert not media.host_allowed("https://scontent.xx.fbcdn.net/a.jpg")
    assert not media.host_allowed("https://foo.googleusercontent.com/a.jpg")


def test_object_names_are_unique_per_upload():
    a = media.object_name("meta_1", "v0", "video/mp4")
    b = media.object_name("meta_1", "v0", "video/mp4")
    assert a != b and a.startswith("ads/meta_1/v0-") and a.endswith(".mp4")


def test_share_view_is_an_allowlist():
    d = {"key": "meta_1", "platform": "meta", "brand": {"name": "B", "avatarUrl": "u"}, "notes": "secret",
         "savedBy": {"uid": {"email": "a@example.com"}}, "boardIds": ["x"],
         "media": [{"id": "v0", "kind": "video", "status": "hosted", "url": "U", "uploadedBy": "a@example.com", "source": "https://cdn/x"},
                   {"id": "v1", "kind": "video", "status": "failed", "pendingSources": ["https://cdn/y"]}]}
    out = store._public_share_ad(d)
    blob = json.dumps(out)
    assert "secret" not in blob and "@example.com" not in blob and "cdn/" not in blob
    assert [m["id"] for m in out["media"]] == ["v0"]
    # The website's slides() selector only renders hosted image/video entries.
    assert [m["id"] for m in out["media"] if m.get("status") == "hosted"] == ["v0"]


def test_transcription_claim_lost_on_transaction_retry():
    from advault import transcribe

    def retry_transaction(key, change):
        assert change({"transcript": {"status": "pending"}})["transcript"]["status"] == "running"
        # A competing worker commits first; Firestore retries against its claim.
        assert change({"transcript": {"status": "running", "startedAt": transcribe.time.time()}}) is None

    with mock.patch.object(store, "modify_ad", side_effect=retry_transaction):
        assert transcribe._claim(store, "meta_1") is False


def test_transcription_claim_succeeds_for_pending_or_stale_work():
    from advault import transcribe

    for transcript in ({"status": "pending"}, {"status": "running", "startedAt": 0}):
        def commit(key, change):
            assert change({"transcript": transcript})["transcript"]["status"] == "running"

        with mock.patch.object(store, "modify_ad", side_effect=commit):
            assert transcribe._claim(store, "meta_1") is True


@pytest.mark.parametrize("current_share", [
    {"token": "old-link", "enabled": False},
    {"token": "new-link", "enabled": True},
    {},
])
def test_obsolete_share_link_cannot_outlive_board_revocation(current_share):
    # Two first-enable requests can leave an enabled share document that is no
    # longer the board's current token. The board is the authority for access.
    snapshot = mock.Mock(exists=True)
    snapshot.to_dict.return_value = {"nodeId": "board-1", "enabled": True}
    database = mock.Mock()
    database.collection.return_value.document.return_value.get.return_value = snapshot
    with mock.patch.object(store, "db", return_value=database), \
         mock.patch.object(store, "get_node", return_value={"id": "board-1", "name": "Shared", "share": current_share}), \
         mock.patch.object(store.cache, "refresh"), \
         mock.patch.object(store.cache, "values", return_value=[]):
        assert store.shared_board("old-link") is None


def test_current_enabled_share_link_remains_available():
    snapshot = mock.Mock(exists=True)
    snapshot.to_dict.return_value = {"nodeId": "board-1", "enabled": True}
    database = mock.Mock()
    database.collection.return_value.document.return_value.get.return_value = snapshot
    with mock.patch.object(store, "db", return_value=database), \
         mock.patch.object(store, "get_node", return_value={"id": "board-1", "name": "Shared", "share": {"token": "current", "enabled": True}}), \
         mock.patch.object(store.cache, "refresh"), \
         mock.patch.object(store.cache, "values", return_value=[]):
        assert store.shared_board("current") == {"board": {"id": "board-1", "name": "Shared"}, "items": []}
