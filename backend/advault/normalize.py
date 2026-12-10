"""Normalise raw ad/post payloads from each platform into one AdVault record.

Every normaliser returns a dict with the same shape (see ``empty_record``) plus a
``media`` plan: the list of assets the backend must download and re-host. Each
asset has ordered ``sources`` (best first) so a failed HD URL can fall back to SD.

The Meta parser started as a port of an earlier internal ad-library capture script.
"""
from __future__ import annotations

import re
from datetime import datetime, timezone
from urllib.parse import urlsplit

PLATFORMS = ("meta", "tiktok", "tiktok_organic", "instagram", "pinterest", "linkedin", "youtube")
FORMATS = ("video", "image", "carousel", "text")
MAX_MEDIA = 24


class NormalizeError(ValueError):
    pass


def _s(v) -> str:
    if isinstance(v, dict):
        v = v.get("text")
    return str(v).strip() if v is not None else ""


def safe_url(u) -> str:
    """Only http(s) links are kept (no javascript:, data:, etc.)."""
    u = _s(u)
    return u[:2000] if re.match(r"^https?://[^\s]+$", u, re.I) else ""


def _date(ts) -> str:
    """Unix seconds (int/str), ms, or ISO string -> YYYY-MM-DD (UTC)."""
    if ts in (None, "", 0):
        return ""
    if isinstance(ts, str) and not ts.isdigit():
        m = re.match(r"(\d{4}-\d{2}-\d{2})", ts)
        return m.group(1) if m else ""
    try:
        n = int(ts)
        if n > 10**11:  # milliseconds
            n //= 1000
        return datetime.fromtimestamp(n, tz=timezone.utc).strftime("%Y-%m-%d")
    except (ValueError, OverflowError, OSError):
        return ""


def url_identity(u: str) -> str:
    """Stable identity for de-duplicating CDN URLs (signed query strings differ)."""
    if not u:
        return ""
    p = urlsplit(u)
    return p.path or u


def empty_record(platform: str, ad_id: str) -> dict:
    return {
        "key": f"{platform}_{ad_id}",
        "platform": platform,
        "source": "",
        "adId": str(ad_id),
        "url": "",
        "brand": {"name": "", "id": "", "profileUrl": "", "avatarSource": ""},
        "text": {"body": "", "title": "", "description": "", "caption": "", "cta": "", "ctaType": "", "landingUrl": ""},
        "format": "image",
        "isDco": False,
        "isActive": None,
        "startDate": "",
        "endDate": "",
        "platforms": [],
        "cards": [],
        "stats": {},
        "extra": {},
        "media": [],
    }


class MediaPlan:
    """Collects assets to download, de-duplicating by URL path."""

    def __init__(self):
        self.items: list[dict] = []
        self._seen: dict[str, str] = {}
        self._counts = {"video": 0, "image": 0, "poster": 0}

    def add(self, kind: str, sources, role: str = "main", card: int | None = None, poster_of: str | None = None) -> str | None:
        sources = [s for s in (sources or []) if isinstance(s, str) and s.startswith("http")]
        if not sources:
            return None
        ident = url_identity(sources[0])
        if ident in self._seen:
            return self._seen[ident]
        if kind != "avatar" and len([i for i in self.items if i["kind"] != "avatar"]) >= MAX_MEDIA:
            return None
        if kind == "avatar":
            mid = "avatar"
        else:
            mid = f"{kind[0]}{self._counts[kind]}"
            self._counts[kind] += 1
        item = {"id": mid, "kind": kind, "role": role, "sources": sources}
        if card is not None:
            item["card"] = card
        if poster_of:
            item["posterOf"] = poster_of
        self.items.append(item)
        self._seen[ident] = mid
        return mid


def _first(*vals):
    for v in vals:
        if v:
            return v
    return ""


# ---------------------------------------------------------------- Meta Ad Library

def normalize_meta(raw: dict) -> dict:
    if not isinstance(raw, dict):
        raise NormalizeError("Meta ad must be an object")
    # Accept the deeplink/ReactRenderer wrappers some pages use.
    for k in ("deeplinkAdCard", "deeplink_ad_archive", "adCard"):
        if isinstance(raw.get(k), dict) and raw[k].get("ad_archive_id"):
            raw = raw[k]
    ad_id = str(raw.get("ad_archive_id") or raw.get("adArchiveID") or raw.get("adArchiveId") or "").strip()
    if not re.fullmatch(r"[0-9]{5,25}", ad_id):
        raise NormalizeError("Missing ad_archive_id")
    snap = raw.get("snapshot") or {}
    rec = empty_record("meta", ad_id)
    rec["source"] = "ad_library"
    rec["url"] = f"https://www.facebook.com/ads/library/?id={ad_id}"

    rec["brand"] = {
        "name": _s(_first(raw.get("page_name"), snap.get("page_name")))[:500],
        "id": _s(_first(raw.get("page_id"), snap.get("page_id")))[:64],
        "profileUrl": safe_url(snap.get("page_profile_uri")),
        "avatarSource": safe_url(snap.get("page_profile_picture_url")),
    }
    body = snap.get("body")
    body_text = body.get("text", "") if isinstance(body, dict) else (body or "")
    rec["text"] = {
        "body": _s(body_text),
        "title": _s(snap.get("title")),
        "description": _s(snap.get("link_description")),
        "caption": _s(snap.get("caption")),
        "cta": _s(snap.get("cta_text")),
        "ctaType": _s(snap.get("cta_type")),
        "landingUrl": safe_url(snap.get("link_url")),
    }
    rec["isActive"] = bool(raw.get("is_active")) if raw.get("is_active") is not None else None
    rec["startDate"] = _date(raw.get("start_date"))
    rec["endDate"] = _date(raw.get("end_date"))
    pp = raw.get("publisher_platform") or raw.get("publisherPlatform") or []
    if isinstance(pp, str):
        pp = [pp]
    rec["platforms"] = [str(p).lower()[:40] for p in pp if isinstance(p, str)][:12]

    display = (snap.get("display_format") or "").upper()
    cards = [c for c in (snap.get("cards") or []) if isinstance(c, dict)]
    videos = [v for v in (snap.get("videos") or []) if isinstance(v, dict)]
    images = [i for i in (snap.get("images") or []) if isinstance(i, dict)]
    extra_videos = [v for v in (snap.get("extra_videos") or []) if isinstance(v, dict)]
    extra_images = [i for i in (snap.get("extra_images") or []) if isinstance(i, dict)]

    plan = MediaPlan()
    if rec["brand"]["avatarSource"]:
        plan.add("avatar", [rec["brand"]["avatarSource"]], role="avatar")

    def add_video(v, role, card=None):
        vid = plan.add("video", [v.get("video_hd_url"), v.get("video_sd_url"), v.get("watermarked_video_hd_url"), v.get("watermarked_video_sd_url")], role, card)
        if vid and v.get("video_preview_image_url"):
            plan.add("poster", [v["video_preview_image_url"]], role, card, poster_of=vid)
        return vid

    def add_image(i, role, card=None):
        return plan.add("image", [i.get("original_image_url"), i.get("resized_image_url"), i.get("watermarked_resized_image_url")], role, card)

    for v in videos:
        add_video(v, "main")
    for i in images:
        add_image(i, "main")
    out_cards = []
    for idx, c in enumerate(cards):
        mids = []
        if c.get("video_hd_url") or c.get("video_sd_url"):
            m = add_video(c, "card", idx)
        else:
            m = add_image(c, "card", idx)
        if m:
            mids.append(m)
        out_cards.append({
            "body": _s(c.get("body")),
            "title": _s(c.get("title")),
            "description": _s(c.get("link_description")),
            "caption": _s(c.get("caption")),
            "cta": _s(c.get("cta_text")),
            "ctaType": _s(c.get("cta_type")),
            "landingUrl": safe_url(c.get("link_url")),
            "media": mids,
        })
    for v in extra_videos:
        add_video(v, "extra")
    for i in extra_images:
        add_image(i, "extra")
    rec["cards"] = out_cards

    # Format: like other ad-saving tools, show Video / Image / Carousel. DCO is flagged separately and
    # classified by what its cards contain (same rule as capture_engine._parse_graphql_ad).
    has_video = any(m["kind"] == "video" for m in plan.items)
    n_visual = len([m for m in plan.items if m["kind"] in ("video", "image")])
    if display == "DCO":
        rec["isDco"] = True
        rec["format"] = "video" if has_video else ("image" if n_visual else "text")
    elif (cards and (display in ("CAROUSEL", "DPA", "MULTI_IMAGES", "MULTI_VIDEOS", "MULTI_MEDIA") or len(cards) > 1)) \
            or len(images) > 1 or len(videos) > 1 or display in ("MULTI_IMAGES", "MULTI_VIDEOS"):
        rec["format"] = "carousel"
    elif videos or has_video:
        rec["format"] = "video"
    elif n_visual:
        rec["format"] = "image"
    else:
        rec["format"] = "text"
    if rec["isDco"] and not rec["text"]["body"] and out_cards:
        first = out_cards[0]
        for k in ("body", "title", "description", "cta", "landingUrl"):
            rec["text"][k] = rec["text"][k] or first.get(k, "")

    rec["stats"] = {
        k: v for k, v in {
            "collationCount": raw.get("collation_count"),
            "impressions": (raw.get("impressions_with_index") or {}).get("impressions_text"),
            "spend": raw.get("spend") if isinstance(raw.get("spend"), (str, int, float)) else None,
            "reach": raw.get("reach_estimate") if isinstance(raw.get("reach_estimate"), (str, int, float)) else None,
            "pageLikes": snap.get("page_like_count"),
        }.items() if v not in (None, "", -1)
    }
    rec["extra"] = {
        "displayFormat": display,
        "collationId": str(raw.get("collation_id") or ""),
        "categories": [x for x in raw.get("categories") or [] if isinstance(x, str)],
        "countries": [x for x in raw.get("targeted_or_reached_countries") or [] if isinstance(x, str)],
        "pageCategories": [x for x in snap.get("page_categories") or [] if isinstance(x, str)],
    }
    rec["media"] = plan.items
    return rec


# ---------------------------------------------------------------- canonical / DOM-scraped

def normalize_canonical(platform: str, data: dict) -> dict:
    """For platforms whose content script already builds the record (LinkedIn, YouTube,
    TikTok, Instagram, Pinterest). Validates and re-shapes it; never trusts unknown keys."""
    if platform not in PLATFORMS or platform == "meta":
        raise NormalizeError(f"Unsupported platform {platform}")
    ad_id = str(data.get("adId") or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", ad_id):
        raise NormalizeError("Missing or invalid adId")
    rec = empty_record(platform, ad_id)
    rec["source"] = str(data.get("source") or "")[:40]
    rec["url"] = safe_url(data.get("url"))
    b = data.get("brand") if isinstance(data.get("brand"), dict) else {}
    rec["brand"] = {"name": _s(b.get("name"))[:500], "id": _s(b.get("id"))[:200],
                    "profileUrl": safe_url(b.get("profileUrl")), "avatarSource": safe_url(b.get("avatarSource"))}
    t = data.get("text") if isinstance(data.get("text"), dict) else {}
    rec["text"] = {k: _s(t.get(k))[:10000] for k in rec["text"]}
    rec["text"]["landingUrl"] = safe_url(t.get("landingUrl"))
    rec["isActive"] = data.get("isActive") if isinstance(data.get("isActive"), bool) else None
    rec["startDate"] = _date(data.get("startDate"))
    rec["endDate"] = _date(data.get("endDate"))
    rec["platforms"] = [str(p).lower()[:40] for p in (data.get("platforms") or [])][:10]
    rec["stats"] = {str(k)[:40]: v for k, v in (data.get("stats") or {}).items() if isinstance(v, (int, float, str))}
    rec["extra"] = {str(k)[:40]: (v if not isinstance(v, list) else [x for x in v if isinstance(x, (int, float, str, bool))][:50])
                    for k, v in (data.get("extra") or {}).items() if isinstance(v, (int, float, str, bool, list))}

    plan = MediaPlan()
    if rec["brand"]["avatarSource"]:
        plan.add("avatar", [rec["brand"]["avatarSource"]], role="avatar")
    out_cards = []
    raw_cards = data.get("cards") or []
    for m in data.get("media") or []:
        if not isinstance(m, dict):
            continue
        kind = m.get("kind")
        if kind not in ("video", "image"):
            continue
        srcs = m.get("sources") or ([m["url"]] if m.get("url") else [])
        mid = plan.add(kind, srcs, m.get("role") or "main", m.get("card"))
        if mid and kind == "video" and m.get("poster"):
            plan.add("poster", [m["poster"]], m.get("role") or "main", m.get("card"), poster_of=mid)
    for idx, c in enumerate(raw_cards[:MAX_MEDIA]):
        if not isinstance(c, dict):
            continue
        mids = [x["id"] for x in plan.items if x.get("card") == idx and x["kind"] != "poster"]
        card = {k: _s(c.get(k))[:5000] for k in ("body", "title", "description", "caption", "cta", "ctaType")}
        out_cards.append({**card, "landingUrl": safe_url(c.get("landingUrl")), "media": mids})
    rec["cards"] = out_cards
    fmt = data.get("format")
    has_video = any(x["kind"] == "video" for x in plan.items)
    n_main = len([x for x in plan.items if x["kind"] in ("video", "image")])
    if fmt in FORMATS:
        rec["format"] = fmt
    else:
        rec["format"] = "carousel" if n_main > 1 and len(out_cards) > 1 else ("video" if has_video else "image")
    rec["media"] = plan.items
    return rec


def normalize(platform: str, payload: dict) -> dict:
    if platform == "meta":
        return normalize_meta(payload)
    return normalize_canonical(platform, payload)


def search_text(rec: dict) -> str:
    parts = [rec["brand"].get("name", ""), *rec["text"].values()]
    for c in rec.get("cards", []):
        parts += [c.get("body", ""), c.get("title", ""), c.get("description", "")]
    tr = (rec.get("transcript") or {}).get("text") or ""
    parts.append(tr)
    return " ".join(p for p in parts if p).lower()


