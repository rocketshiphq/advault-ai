"""Payloads built by the extension (tools/gen-canonical-fixtures.js) must normalise cleanly."""
import json
from pathlib import Path

import pytest

from advault.normalize import normalize

CASES = json.loads((Path(__file__).parent / "fixtures" / "canonical_payloads.json").read_text())


@pytest.mark.parametrize("name", sorted(CASES))
def test_extension_payload_normalises(name):
    platform, payload = CASES[name]
    rec = normalize(platform, payload)
    assert rec["key"] == f"{platform}_{payload['adId']}"
    visual = [m for m in rec["media"] if m["kind"] in ("video", "image")]
    assert visual, "every payload must carry at least one media item"
    assert all(s.startswith("https://") for m in rec["media"] for s in m["sources"])
    assert rec["format"] == payload["format"]
    if payload["format"] == "carousel":
        assert len(rec["cards"]) == len(visual) > 1
    if payload["format"] == "video" and platform != "youtube":
        assert any(m["kind"] == "poster" for m in rec["media"]) or platform == "tiktok_organic"
    assert rec["brand"]["name"] or platform == "tiktok"


def test_extension_cors_requires_exact_configured_origin(monkeypatch):
    import importlib
    import main
    monkeypatch.setenv("ADVAULT_EXTENSION_ORIGINS", "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
    monkeypatch.setenv("ADVAULT_WEB_ORIGINS", "https://advault.example.com")
    main = importlib.reload(main)
    assert main.ALLOWED_ORIGINS.fullmatch("https://advault.example.com")
    assert main.ALLOWED_ORIGINS.fullmatch("chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
    assert not main.ALLOWED_ORIGINS.fullmatch("chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb")

