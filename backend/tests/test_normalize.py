"""Parser tests on real public Meta Ad Library objects captured 2026-10-21."""
import json
from pathlib import Path

import pytest

from advault.normalize import NormalizeError, normalize, normalize_canonical, normalize_meta, search_text

FIX = json.loads((Path(__file__).parent / "fixtures" / "meta_ads.json").read_text())


def kinds(rec, kind):
    return [m for m in rec["media"] if m["kind"] == kind]


def test_video_ad():
    raw = FIX["VIDEO"]
    rec = normalize_meta(raw)
    assert rec["key"] == f"meta_{raw['ad_archive_id']}"
    assert rec["format"] == "video" and not rec["isDco"]
    assert rec["brand"]["name"] == raw["page_name"] and rec["brand"]["id"] == raw["page_id"]
    assert rec["text"]["body"] == raw["snapshot"]["body"]["text"]
    assert rec["text"]["title"] == raw["snapshot"]["title"]
    assert rec["text"]["cta"] == raw["snapshot"]["cta_text"]
    assert rec["text"]["landingUrl"] == raw["snapshot"]["link_url"]
    assert rec["startDate"] and len(rec["startDate"]) == 10
    assert rec["isActive"] is raw["is_active"]
    assert rec["platforms"] == [p.lower() for p in raw["publisher_platform"]]
    v = kinds(rec, "video")
    assert len(v) == 1
    # HD first, SD as fallback
    assert v[0]["sources"][0] == raw["snapshot"]["videos"][0]["video_hd_url"]
    assert raw["snapshot"]["videos"][0]["video_sd_url"] in v[0]["sources"]
    p = kinds(rec, "poster")
    assert p and p[0]["posterOf"] == v[0]["id"]
    assert rec["media"][0]["kind"] == "avatar"
    assert rec["url"] == f"https://www.facebook.com/ads/library/?id={raw['ad_archive_id']}"


def test_image_ad():
    rec = normalize_meta(FIX["IMAGE"])
    assert rec["format"] == "image"
    imgs = kinds(rec, "image")
    assert len(imgs) == 1
    assert imgs[0]["sources"][0] == FIX["IMAGE"]["snapshot"]["images"][0]["original_image_url"]
    assert not kinds(rec, "video")


def test_carousel_ad_keeps_every_card():
    raw = FIX["CAROUSEL"]
    rec = normalize_meta(raw)
    assert rec["format"] == "carousel"
    assert len(rec["cards"]) == len(raw["snapshot"]["cards"]) == 10
    assert rec["cards"][0]["title"] == raw["snapshot"]["cards"][0]["title"]
    assert all(c["media"] for c in rec["cards"])
    assert {m["card"] for m in rec["media"] if m["role"] == "card"} <= set(range(10))


def test_dpa_catalogue_cards_are_carousel():
    rec = normalize_meta(FIX["DPA"])
    assert rec["format"] == "carousel"
    assert len(rec["cards"]) == 6


def test_multi_images_without_cards_is_carousel():
    rec = normalize_meta(FIX["MULTI_IMAGES"])
    assert rec["format"] == "carousel"
    assert len(kinds(rec, "image")) == 7


def test_dco_is_flagged_and_classified_by_card_media():
    raw = FIX["DCO"]
    rec = normalize_meta(raw)
    assert rec["isDco"] is True
    card_has_video = any(c.get("video_hd_url") or c.get("video_sd_url") for c in raw["snapshot"]["cards"])
    assert rec["format"] == ("video" if card_has_video else "image")
    assert len(rec["cards"]) == len(raw["snapshot"]["cards"])
    # Repeated creatives across DCO variants are downloaded once
    srcs = [m["sources"][0].split("?")[0] for m in rec["media"]]
    assert len(srcs) == len(set(srcs))


def test_text_only_ad():
    rec = normalize_meta(FIX["TEXT"])
    assert rec["format"] == "text"
    assert not kinds(rec, "video") and not kinds(rec, "image")


def test_wrappers_and_bad_input():
    raw = FIX["IMAGE"]
    assert normalize("meta", {"deeplinkAdCard": raw})["adId"] == raw["ad_archive_id"]
    with pytest.raises(NormalizeError):
        normalize_meta({"snapshot": {}})
    with pytest.raises(NormalizeError):
        normalize_meta("nope")


def test_media_cap():
    raw = json.loads(json.dumps(FIX["CAROUSEL"]))
    base = raw["snapshot"]["cards"][0]
    raw["snapshot"]["cards"] = [dict(base, original_image_url=f"https://scontent.xx.fbcdn.net/x/{i}.jpg", resized_image_url=None) for i in range(60)]
    rec = normalize_meta(raw)
    assert len([m for m in rec["media"] if m["kind"] != "avatar"]) <= 24


def test_search_text_covers_brand_copy_and_transcript():
    rec = normalize_meta(FIX["VIDEO"])
    rec["transcript"] = {"text": "Say hello to the owl"}
    s = search_text(rec)
    assert rec["brand"]["name"].lower() in s and "owl" in s


def test_canonical_tiktok_record():
    rec = normalize_canonical("tiktok", {
        "adId": "7301234567890", "source": "creative_center", "url": "https://ads.tiktok.com/x",
        "brand": {"name": "Brand"}, "text": {"body": "Hi", "cta": "Shop now"},
        "media": [{"kind": "video", "sources": ["https://v16m.tiktokcdn.com/a.mp4"], "poster": "https://p16.tiktokcdn.com/c.jpg"}],
        "evil": {"x": 1},
    })
    assert rec["key"] == "tiktok_7301234567890" and rec["format"] == "video"
    assert [m["kind"] for m in rec["media"]] == ["video", "poster"]
    assert "evil" not in rec
    with pytest.raises(NormalizeError):
        normalize_canonical("tiktok", {"adId": "../../etc"})


