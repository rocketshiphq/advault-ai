"""Firestore (database ``advault``) access: ads, the folder/board tree, share links.

Collections
  ads/{platform_adId}   one doc per ad, shared by the whole team (duplicate detection)
  nodes/{id}            folders and boards: {type, name, parentId, order, ...}
  shares/{token}        read-only share links -> board id

Search runs over an in-memory copy of the team's ads, refreshed incrementally by
``updatedAt``. A team library is thousands of docs, which fits easily, and this gives
substring search over brand, ad copy and transcript without a search service.
"""
from __future__ import annotations

import logging
import secrets
import threading
import time
from datetime import datetime, timedelta, timezone

from google.cloud import firestore

from .normalize import search_text

from .organization import setting

DB_NAME = setting("ADVAULT_DB", "gcp.firestoreDatabase", "advault")
PROJECT = setting("GOOGLE_CLOUD_PROJECT", "gcp.project") or None

log = logging.getLogger("advault.store")
_db = None
_lock = threading.Lock()


def db() -> firestore.Client:
    global _db
    if _db is None:
        _db = firestore.Client(project=PROJECT, database=DB_NAME)
    return _db


def now() -> datetime:
    return datetime.now(timezone.utc)


def iso(dt) -> str:
    if isinstance(dt, datetime):
        return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
    return dt or ""


# ------------------------------------------------------------------ cache

class AdCache:
    def __init__(self):
        self.ads: dict[str, dict] = {}
        self.since = None
        self.last = 0.0
        self.lock = threading.Lock()
        self._warm_lock = threading.Lock()
        self._warm_thread: threading.Thread | None = None

    OVERLAP = timedelta(seconds=120)

    def start_warmup(self):
        """Overlap the first cache read with sign-in on a new Cloud Run worker."""
        with self._warm_lock:
            if self._warm_thread is not None:
                return

            def warm():
                started = time.monotonic()
                try:
                    self.refresh()
                except Exception as exc:
                    log.warning("ad cache warmup failed after %.2fs (%s)",
                                time.monotonic() - started, type(exc).__name__)
                else:
                    with self.lock:
                        count = len(self.ads)
                    log.info("ad cache warmup loaded %d ads in %.2fs", count, time.monotonic() - started)

            thread = threading.Thread(target=warm, daemon=True, name="ad-cache-warmup")
            try:
                thread.start()
            except Exception as exc:
                log.warning("ad cache warmup could not start (%s)", type(exc).__name__)
                return
            self._warm_thread = thread

    def refresh(self, force: bool = False):
        """Pull docs changed since the last refresh. Writers stamp updatedAt before commit and
        several instances write concurrently, so re-read a 2-minute overlap to avoid missing a
        write that committed late."""
        with self.lock:
            if not force and time.time() - self.last < 3:
                return
            q = db().collection("ads")
            if self.since is not None:
                q = q.where(filter=firestore.FieldFilter("updatedAt", ">", self.since - self.OVERLAP))
            q = q.order_by("updatedAt")
            for snap in q.stream():
                try:
                    d = snap.to_dict()
                    d["_search"] = search_text(d)
                    self.ads[snap.id] = d
                    if self.since is None or d["updatedAt"] > self.since:
                        self.since = d["updatedAt"]
                except Exception:  # one malformed doc must not break search for everyone
                    log.exception("skipping unreadable ad %s", snap.id)
            self.last = time.time()

    def put(self, key: str, doc: dict):
        doc = dict(doc)
        try:
            doc["_search"] = search_text(doc)
        except Exception:
            doc["_search"] = ""
        with self.lock:
            self.ads[key] = doc

    def items(self) -> list[tuple[str, dict]]:
        with self.lock:
            return list(self.ads.items())

    def values(self) -> list[dict]:
        with self.lock:
            return list(self.ads.values())


cache = AdCache()


# ------------------------------------------------------------------ ads

def media_identity(m: dict) -> set:
    from .normalize import url_identity
    srcs = [m.get("source")] + list(m.get("sources") or []) + list(m.get("pendingSources") or [])
    return {url_identity(u) for u in srcs if u}


def merge_media(new: list[dict], old: list[dict]) -> list[dict]:
    """Keep already-hosted files when the same source shows up again (matched by URL path,
    not by position, so reordered DCO cards cannot pick up the wrong file)."""
    if not new:
        return old
    hosted_old = [m for m in old if m.get("status") == "hosted"]
    out = []
    for m in new:
        if m.get("status") == "hosted":
            out.append(m)
            continue
        ident = media_identity(m)
        prev = next((h for h in hosted_old if media_identity(h) & ident), None)
        if prev:
            keep = {k: prev[k] for k in ("path", "url", "contentType", "bytes", "status", "source") if k in prev}
            out.append({**{k: v for k, v in m.items() if k not in ("error", "pendingSources")}, **keep})
        else:
            out.append(m)
    return out


def get_ad(key: str) -> dict | None:
    snap = db().collection("ads").document(key).get()
    return snap.to_dict() if snap.exists else None


def _ids(user) -> set:
    """A user's identities in savedBy/favoritedBy: uid, plus "email:<addr>" used for records
    imported or saved on someone's behalf before that person ever signed in to AdVault."""
    if not user:
        return set()
    if isinstance(user, str):
        return {user}
    return {user.get("uid"), "email:" + (user.get("email") or "")} - {None, "email:"}


def public_ad(d: dict, user=None) -> dict:
    """Shape an ad doc for the API (drops internals)."""
    out = {k: v for k, v in d.items() if not k.startswith("_") and k not in ("savedBy", "favoritedBy", "updatedAt", "firstSavedAt", "lastSavedAt", "rawPath")}
    out["savedBy"] = [{"uid": u, **{k: (iso(v) if k == "at" else v) for k, v in info.items()}} for u, info in (d.get("savedBy") or {}).items()]
    out["savedBy"].sort(key=lambda x: x.get("at", ""))
    out["firstSavedAt"] = iso(d.get("firstSavedAt"))
    out["lastSavedAt"] = iso(d.get("lastSavedAt"))
    out["updatedAt"] = iso(d.get("updatedAt"))
    me = _ids(user)
    out["favorite"] = bool(me & set(d.get("favoritedBy") or []))
    out["favoriteCount"] = len(d.get("favoritedBy") or [])
    out["savedByMe"] = bool(me & set((d.get("savedBy") or {}).keys()))
    return out


def save_ad(rec: dict, user: dict, board_ids: list[str], raw_path: str | None, saved_at=None,
            favorited_by: list[str] | None = None, *, create_only: bool = False, preserve_existing: bool = False) -> tuple[dict, bool]:
    """Create or merge an ad. Returns (doc, created). Re-saving adds boards and the saver,
    and refreshes metadata, but never throws away media that was already re-hosted."""
    ref = db().collection("ads").document(rec["key"])
    ts = now()
    at = saved_at or ts

    @firestore.transactional
    def txn(tx):
        snap = ref.get(transaction=tx)
        saver = {"email": user["email"], "name": user.get("name", ""), "at": at}
        if snap.exists:
            cur = snap.to_dict()
            if create_only:
                return cur, False
            boards = list(dict.fromkeys((cur.get("boardIds") or []) + board_ids))
            saved_by = cur.get("savedBy") or {}
            if user["uid"] not in saved_by:
                saved_by[user["uid"]] = saver
            if preserve_existing and not cur.get("deleted"):
                upd = {**cur, "boardIds": boards, "savedBy": saved_by, "savedByUids": list(saved_by),
                       "lastSavedAt": ts, "updatedAt": ts}
                tx.set(ref, upd)
                return upd, False
            media = merge_media(rec.get("media") or [], cur.get("media", []))
            upd = {**rec, "media": media, "boardIds": boards, "savedBy": saved_by,
                   "savedByUids": list(saved_by.keys()), "lastSavedAt": ts, "updatedAt": ts, "deleted": False}
            for keep in ("transcript", "favoritedBy", "firstSavedAt", "notes"):
                if keep in cur:
                    upd[keep] = cur[keep]
            if favorited_by:
                upd["favoritedBy"] = sorted(set(upd.get("favoritedBy") or []) | set(favorited_by))
            if saved_at and (not cur.get("firstSavedAt") or saved_at < cur["firstSavedAt"]):
                upd["firstSavedAt"] = saved_at
            if raw_path:
                upd["rawPath"] = raw_path
            tx.set(ref, upd)
            return upd, False
        doc = {**rec, "boardIds": list(dict.fromkeys(board_ids)), "savedBy": {user["uid"]: saver},
               "savedByUids": [user["uid"]], "favoritedBy": sorted(set(favorited_by or [])), "firstSavedAt": at, "lastSavedAt": at,
               "updatedAt": ts, "deleted": False}
        if raw_path:
            doc["rawPath"] = raw_path
        tx.set(ref, doc)
        return doc, True

    doc, created = txn(db().transaction())
    cache.put(rec["key"], doc)
    return doc, created


def modify_ad(key: str, fn) -> dict | None:
    """Transactional read-modify-write: fn(current_doc) -> dict of field updates (or None)."""
    ref = db().collection("ads").document(key)

    @firestore.transactional
    def txn(tx):
        snap = ref.get(transaction=tx)
        if not snap.exists:
            return None
        cur = snap.to_dict()
        upd = fn(cur)
        if not upd:
            return cur
        upd["updatedAt"] = now()
        tx.update(ref, upd)
        cur.update(upd)
        return cur

    d = txn(db().transaction())
    if d is not None:
        cache.put(key, d)
    return d


def update_ad(key: str, fields: dict) -> dict | None:
    ref = db().collection("ads").document(key)
    fields = {**fields, "updatedAt": now()}
    ref.update(fields)
    d = ref.get().to_dict()
    cache.put(key, d)
    return d


def set_media_item(key: str, item: dict, derive=None) -> dict:
    """Replace one media item (by id) and recompute derived fields, atomically."""
    def fn(cur):
        media = [item if m["id"] == item["id"] else m for m in cur.get("media", [])]
        upd = {"media": media}
        if derive:
            tmp = derive({**cur, "media": media})
            upd.update(thumbnail=tmp["thumbnail"], brand=tmp["brand"], mediaStatus=tmp["mediaStatus"], media=tmp["media"])
        return upd
    return modify_ad(key, fn)


def ad_status(keys: list[str], user) -> dict:
    cache.refresh()
    me = _ids(user)
    out = {}
    snapshot = dict(cache.items())
    for k in keys:
        d = snapshot.get(k)
        if d and not d.get("deleted"):
            out[k] = {"saved": True, "boardIds": d.get("boardIds", []), "savedByMe": bool(me & set((d.get("savedBy") or {}).keys())),
                      "savedBy": [v.get("email") for v in (d.get("savedBy") or {}).values()]}
    return out


def _date_ok(d: dict, frm: str, to: str) -> bool:
    s = iso(d.get("firstSavedAt"))[:10]
    return (not frm or s >= frm) and (not to or s <= to)


def search(user, p: dict) -> dict:
    """p: tab (my|team|fav), board, folder (list of board ids), brand[], format[], platform[],
    status (active|inactive), savedBy[], from, to, q, sort, offset, limit."""
    cache.refresh()
    me = _ids(user)
    tab = p.get("tab") or "team"
    strs = lambda v: {x for x in (v if isinstance(v, list) else []) if isinstance(x, str)}
    boards = strs(p.get("boards"))
    q = str(p.get("q") or "").strip().lower()
    brands, fmts, plats, savers = (strs(p.get(k)) for k in ("brand", "format", "platform", "savedBy"))
    status = str(p.get("status") or "")
    frm, to = str(p.get("from") or ""), str(p.get("to") or "")

    base = []
    for d in cache.values():
        if d.get("deleted"):
            continue
        if tab == "my" and not me & set((d.get("savedBy") or {}).keys()):
            continue
        if tab == "fav" and not me & set(d.get("favoritedBy") or []):
            continue
        if boards and not boards.intersection(d.get("boardIds") or []):
            continue
        if q and not all(term in d["_search"] for term in q.split()):
            continue
        if not _date_ok(d, frm, to):
            continue
        base.append(d)

    def match(d, skip=None):
        if skip != "brand" and brands and d["brand"].get("name") not in brands:
            return False
        if skip != "format" and fmts and d.get("format") not in fmts and not ("dco" in fmts and d.get("isDco")):
            return False
        if skip != "platform" and plats and d.get("platform") not in plats:
            return False
        if skip != "status" and status and (d.get("isActive") is True) != (status == "active"):
            return False
        if skip != "savedBy" and savers and not savers.intersection(v.get("email") for v in (d.get("savedBy") or {}).values()):
            return False
        return True

    def facet(name, fn):
        counts: dict[str, int] = {}
        for d in base:
            if match(d, skip=name):
                for v in fn(d):
                    if v:
                        counts[v] = counts.get(v, 0) + 1
        return sorted(({"value": k, "count": v} for k, v in counts.items()), key=lambda x: (-x["count"], x["value"]))

    facets = {
        "brand": facet("brand", lambda d: [d["brand"].get("name")]),
        "format": facet("format", lambda d: [d.get("format")] + (["dco"] if d.get("isDco") else [])),
        "platform": facet("platform", lambda d: [d.get("platform")]),
        "status": facet("status", lambda d: ["active" if d.get("isActive") is True else "inactive"]),
        "savedBy": facet("savedBy", lambda d: [v.get("email") for v in (d.get("savedBy") or {}).values()]),
    }
    items = [d for d in base if match(d)]
    sort = p.get("sort") or "saved_desc"
    keyf = {
        "saved_desc": lambda d: d.get("lastSavedAt"),
        "saved_asc": lambda d: d.get("lastSavedAt"),
        "started_desc": lambda d: d.get("startDate") or "",
    }.get(sort, lambda d: d.get("lastSavedAt"))
    items.sort(key=keyf, reverse=(sort != "saved_asc"))
    def _int(v, default):
        try:
            return int(v)
        except (TypeError, ValueError):
            return default
    off = max(0, _int(p.get("offset"), 0))
    lim = min(100, max(1, _int(p.get("limit"), 40)))
    page = items[off: off + lim]
    return {"total": len(items), "offset": off, "items": [public_ad(d, user) for d in page],
            "nextOffset": off + lim if off + lim < len(items) else None, "facets": facets}


def board_counts(node_ids: list[str] | None = None) -> dict[str, int]:
    cache.refresh()
    counts: dict[str, int] = {}
    for d in cache.values():
        if d.get("deleted"):
            continue
        for b in d.get("boardIds") or []:
            counts[b] = counts.get(b, 0) + 1
    if node_ids is not None:
        requested = list(dict.fromkeys(node_ids))
        if not requested:
            return {}
        refs = [db().collection("nodes").document(node_id) for node_id in requested]
        active = {}
        for snap in db().get_all(refs):
            node = snap.to_dict() if snap.exists else None
            if node and not node.get("deleted") and node.get("type") == "board":
                active[snap.id] = counts.get(snap.id, 0)
        return active
    return counts


# ------------------------------------------------------------------ tree

def list_nodes(*, defer_counts: bool = False) -> list[dict]:
    # The first library load refreshes thousands of ads. The tree is independent
    # of that data, so its initial render can skip counts and fill them separately.
    counts = None if defer_counts else board_counts()
    out = []
    for snap in db().collection("nodes").stream():
        d = snap.to_dict()
        if d.get("deleted"):
            continue
        count = counts.get(snap.id, 0) if counts is not None else None
        out.append({"id": snap.id, "type": d["type"], "name": d["name"], "parentId": d.get("parentId"),
                    "order": d.get("order", 0), "createdBy": (d.get("createdBy") or {}).get("email", ""),
                    "createdAt": iso(d.get("createdAt")), "count": count if d["type"] == "board" else None,
                    "share": {"enabled": bool((d.get("share") or {}).get("enabled")), "token": (d.get("share") or {}).get("token")} if d["type"] == "board" else None})
    out.sort(key=lambda n: (n["order"], n["name"].lower()))
    return out


def get_node(nid: str) -> dict | None:
    snap = db().collection("nodes").document(nid).get()
    if not snap.exists or snap.to_dict().get("deleted"):
        return None
    return {"id": nid, **snap.to_dict()}


def _would_cycle(nid: str, parent: str | None, read_node=None) -> bool:
    read_node = read_node or get_node
    seen = set()
    while parent:
        if parent == nid or parent in seen:
            return True
        seen.add(parent)
        p = read_node(parent)
        parent = p.get("parentId") if p else None
    return False


def create_node(kind: str, name: str, parent: str | None, user: dict, node_id: str | None = None) -> dict:
    if parent:
        pn = get_node(parent)
        if not pn or pn["type"] != "folder":
            raise ValueError("Parent must be a folder")
    ref = db().collection("nodes").document(node_id) if node_id else db().collection("nodes").document()
    ts = now()
    doc = {"type": kind, "name": name, "parentId": parent, "order": ts.timestamp(),
           "createdBy": {"uid": user["uid"], "email": user["email"]}, "createdAt": ts, "updatedAt": ts}
    ref.set(doc)
    return {"id": ref.id, **doc}


def update_node(nid: str, fields: dict) -> dict:
    nodes = db().collection("nodes")

    @firestore.transactional
    def txn(tx):
        def read_node(node_id):
            snap = nodes.document(node_id).get(transaction=tx)
            d = snap.to_dict() if snap.exists else None
            return {"id": node_id, **d} if d and not d.get("deleted") else None

        n = read_node(nid)
        if not n:
            raise KeyError(nid)
        upd = {"updatedAt": now()}
        if "name" in fields:
            upd["name"] = fields["name"]
        if "parentId" in fields:
            parent = fields["parentId"] or None
            if parent:
                pn = read_node(parent)
                if not pn or pn["type"] != "folder":
                    raise ValueError("Parent must be a folder")
                if _would_cycle(nid, parent, read_node):
                    raise ValueError("Cannot move a folder into itself")
            upd["parentId"] = parent
        if "order" in fields:
            upd["order"] = float(fields["order"])
        tx.update(nodes.document(nid), upd)
        return {**n, **upd}

    return txn(db().transaction())


def delete_node(nid: str):
    n = get_node(nid)
    if not n:
        raise KeyError(nid)
    if n["type"] == "folder":
        # Children move up to this folder's parent; nothing is lost.
        for snap in db().collection("nodes").where(filter=firestore.FieldFilter("parentId", "==", nid)).stream():
            snap.reference.update({"parentId": n.get("parentId"), "updatedAt": now()})
    else:
        cache.refresh(force=True)
        for key, d in cache.items():
            if nid in (d.get("boardIds") or []):
                db().collection("ads").document(key).update({"boardIds": firestore.ArrayRemove([nid]), "updatedAt": now()})
                cache.put(key, get_ad(key))
        if (n.get("share") or {}).get("token"):
            db().collection("shares").document(n["share"]["token"]).delete()
    db().collection("nodes").document(nid).update({"deleted": True, "updatedAt": now()})


def set_share(nid: str, enabled: bool, user: dict) -> dict:
    n = get_node(nid)
    if not n or n["type"] != "board":
        raise KeyError(nid)
    share = n.get("share") or {}
    token = share.get("token")
    if enabled and not token:
        token = secrets.token_urlsafe(18)
    if token:
        db().collection("shares").document(token).set({"nodeId": nid, "enabled": enabled, "by": user["email"], "updatedAt": now()})
    db().collection("nodes").document(nid).update({"share": {"token": token, "enabled": enabled}, "updatedAt": now()})
    return {"token": token, "enabled": enabled}


def shared_ad(key: str) -> dict | None:
    ad = get_ad(key)
    if ad is None or ad.get("deleted"):
        return None
    return _public_share_ad(ad)


def shared_board(token: str) -> dict | None:
    snap = db().collection("shares").document(token).get()
    if not snap.exists or not snap.to_dict().get("enabled"):
        return None
    n = get_node(snap.to_dict()["nodeId"])
    if not n:
        return None
    current_share = n.get("share") or {}
    if not current_share.get("enabled") or current_share.get("token") != token:
        return None
    cache.refresh()
    ads = [d for d in cache.values() if not d.get("deleted") and n["id"] in (d.get("boardIds") or [])]
    ads.sort(key=lambda d: d.get("lastSavedAt"), reverse=True)
    return {"board": {"id": n["id"], "name": n["name"]}, "items": [_public_share_ad(d) for d in ads]}


def _public_share_ad(d: dict) -> dict:
    """Read-only view for share links: an explicit allowlist, no emails or internals."""
    media = [{k: m.get(k) for k in ("id", "kind", "status", "role", "card", "url", "contentType", "poster", "posterOf")}
             for m in d.get("media", []) if m.get("status") == "hosted"]
    tr = d.get("transcript") or {}
    b = d.get("brand") or {}
    return {
        "key": d.get("key"), "platform": d.get("platform"), "source": d.get("source"), "adId": d.get("adId"),
        "url": d.get("url"), "brand": {k: b.get(k, "") for k in ("name", "avatarUrl", "profileUrl")},
        "text": d.get("text") or {}, "format": d.get("format"), "isDco": d.get("isDco"), "isActive": d.get("isActive"),
        "startDate": d.get("startDate"), "endDate": d.get("endDate"), "platforms": d.get("platforms") or [],
        "cards": d.get("cards") or [], "stats": d.get("stats") or {}, "thumbnail": d.get("thumbnail"), "media": media,
        "mediaStatus": d.get("mediaStatus"), "extra": {"videoNotStored": bool((d.get("extra") or {}).get("videoNotStored"))},
        "transcript": {k: tr.get(k) for k in ("status", "text", "segments", "language")} if tr else {},
        "savedBy": [], "boardIds": [], "favorite": False,
    }
