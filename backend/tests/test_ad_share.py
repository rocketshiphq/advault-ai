from unittest import mock

import pytest

from advault import store
from main import app


def test_public_ad_uses_current_document_and_public_fields(monkeypatch):
    key = "meta_1"
    doc = {
        "key": key, "notes": "private notes",
        "savedBy": {"uid": {"email": "private@example.com"}},
        "boardIds": ["private-board"],
        "_share": {"token": "obsolete-token"},
        "media": [
            {"id": "v0", "kind": "video", "status": "hosted", "url": "https://example.com/v.mp4"},
            {"id": "v1", "kind": "video", "status": "failed", "pendingSources": ["private source"]},
        ],
    }
    database = mock.Mock()
    collection = database.collection.return_value
    snapshot = collection.document.return_value.get.return_value
    snapshot.exists = True
    snapshot.to_dict.side_effect = lambda: dict(doc)
    monkeypatch.setattr(store, "db", lambda: database)

    client = app.test_client()
    public_url = f"/api/public/ads/{key}"
    response = client.get(public_url)
    database.collection.assert_called_once_with("ads")
    collection.document.assert_called_once_with(key)
    assert response.status_code == 200 and response.headers["Cache-Control"] == "no-store"
    ad = response.json["ad"]
    assert ad["key"] == key
    assert [m["id"] for m in ad["media"]] == ["v0"]
    assert ad["boardIds"] == [] and ad["savedBy"] == []
    for value in ("private notes", "private@example.com", "private-board", "private source", "obsolete-token"):
        assert value not in response.get_data(as_text=True)
    assert client.post(public_url).status_code == 405
    assert client.get(f"/api/ads/{key}").status_code == 401

    doc["deleted"] = True
    assert client.get(public_url).status_code == 404
    snapshot.exists = False
    assert client.get(public_url).status_code == 404


@pytest.mark.parametrize("key", ["invalid-key", "meta_", "M_123"])
def test_public_ad_rejects_malformed_keys(monkeypatch, key):
    lookup = mock.Mock()
    monkeypatch.setattr(store, "get_ad", lookup)
    assert app.test_client().get(f"/api/public/ads/{key}").status_code == 404
    lookup.assert_not_called()
