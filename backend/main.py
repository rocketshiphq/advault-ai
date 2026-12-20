"""AdVault API (Cloud Run service ``advault-backend``)."""
from __future__ import annotations

import logging
import os
import re

from flask import Flask, g, jsonify, request
from werkzeug.exceptions import RequestEntityTooLarge

from advault import media, service, store, transcribe
from advault.auth import require_user
from advault.normalize import PLATFORMS, NormalizeError
from advault.organization import setting_list

logging.basicConfig(level=logging.INFO)
app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = media.ATTACH_MAX_BYTES  # Cloud Run HTTP/1 request cap is 32 MiB
if os.environ.get("K_SERVICE"):
    store.cache.start_warmup()

# The extension, local development and the primary website origin (the first of webOrigins).
_WEB = setting_list("ADVAULT_WEB_ORIGINS", "webOrigins")[:1]
_EXTENSION_ORIGINS = setting_list("ADVAULT_EXTENSION_ORIGINS", "extensionOrigins")
ALLOWED_ORIGINS = re.compile(r"^(" + "".join(re.escape(o) + "|" for o in (*_EXTENSION_ORIGINS, *_WEB)) + r"http://localhost:\d+)$")
KEY_RE = re.compile(r"^[a-z_]{2,20}_[A-Za-z0-9_-]{1,64}$")
NAME_MAX = 120
UPLOAD_MAX_BYTES = 30 * 1024 * 1024



@app.after_request
def cors(resp):
    origin = request.headers.get("Origin", "")
    if ALLOWED_ORIGINS.match(origin):
        resp.headers["Access-Control-Allow-Origin"] = origin
        resp.headers["Vary"] = "Origin"
        resp.headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type"
        resp.headers["Access-Control-Allow-Methods"] = "GET, POST, PATCH, DELETE, OPTIONS"
        resp.headers["Access-Control-Max-Age"] = "3600"
    resp.headers.setdefault("Cache-Control", "no-store")
    return resp


@app.route("/api/<path:_p>", methods=["OPTIONS"])
def preflight(_p):
    return ("", 204)


def bad(msg, code=400):
    return jsonify(error=msg), code


def _board_ids(ids) -> list[str]:
    ids = [str(i) for i in (ids or []) if isinstance(i, str)][:50]
    good = []
    for i in ids:
        n = store.get_node(i)
        if n and n["type"] == "board":
            good.append(i)
    return good


@app.get("/api/health")
def health():
    return jsonify(ok=True, transcribe=transcribe.ENABLED, model=transcribe.MODEL_NAME)


@app.get("/api/me")
@require_user
def me():
    return jsonify(user=g.user)


# ---------------------------------------------------------------- ads

@app.post("/api/ads/upload")
@require_user
def upload_ad():
    try:
        # Reserve capacity before Werkzeug reads and spools the multipart body.
        with media.TRANSFER_SLOTS:
            file = request.files.get("file")
            title = request.form.get("title", "").strip()[:NAME_MAX]
            brand = request.form.get("brand", "").strip()[:NAME_MAX]
            upload_id = request.form.get("uploadId", "")
            if not file or not title or not re.fullmatch(r"[a-f0-9]{32}", upload_id):
                return bad("A file, title and upload ID are required")
            board_id = request.form.get("boardId", "")
            if board_id and not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", board_id):
                return bad("Choose an existing board")
            boards = _board_ids([board_id]) if board_id else []
            if board_id and not boards:
                return bad("Choose an existing board")
            ad, created = service.save_upload(file.stream, title, brand, upload_id, boards, g.user, UPLOAD_MAX_BYTES)
    except (RequestEntityTooLarge, media.MediaTooLarge):
        return bad("Choose an image or video up to 30 MiB", 413)
    except ValueError as e:
        return bad(str(e))
    if ad.get("deleted"):
        return bad("This upload was removed. Start a new upload to add it again.", 409)
    return jsonify(ad=ad), 201 if created else 200


@app.post("/api/ads/save")
@require_user
def save_ad():
    b = request.get_json(silent=True) or {}
    platform = b.get("platform")
    if platform not in PLATFORMS:
        return bad("Unknown platform")
    if not isinstance(b.get("payload"), dict):
        return bad("Missing payload")
    try:
        out = service.save(platform, b["payload"], _board_ids(b.get("boardIds")), g.user, referer=b.get("referer"))
    except NormalizeError as e:
        return bad(str(e))
    return jsonify(out)


@app.post("/api/ads/status")
@require_user
def ads_status():
    keys = [k for k in (request.get_json(silent=True) or {}).get("keys", []) if isinstance(k, str) and KEY_RE.match(k)][:300]
    return jsonify(status=store.ad_status(keys, g.user))


@app.post("/api/ads/search")
@require_user
def ads_search():
    p = request.get_json(silent=True) or {}
    res = store.search(g.user, p)
    transcribe.sweep(store.cache.items())
    return jsonify(res)


@app.get("/api/ads/<key>")
@require_user
def ad_detail(key):
    if not KEY_RE.match(key):
        return bad("Bad key")
    d = store.get_ad(key)
    if not d or d.get("deleted"):
        return bad("Not found", 404)
    return jsonify(ad=store.public_ad(d, g.user))


@app.patch("/api/ads/<key>")
@require_user
def ad_update(key):
    if not KEY_RE.match(key):
        return bad("Bad key")
    d = store.get_ad(key)
    if not d or d.get("deleted"):
        return bad("Not found", 404)
    b = request.get_json(silent=True) or {}
    upd = {}
    if "boardIds" in b:
        upd["boardIds"] = _board_ids(b["boardIds"])
    add = _board_ids(b.get("addBoards")) if "addBoards" in b else []
    rm = {x for x in (b.get("removeBoards") or []) if isinstance(x, str)} if isinstance(b.get("removeBoards"), list) else set()
    me = store._ids(g.user)
    if not upd and not add and not rm and "favorite" not in b and "notes" not in b:
        return bad("Nothing to update")

    def change(cur):
        out = dict(upd)
        if add or rm:
            boards = list(dict.fromkeys(out.get("boardIds", cur.get("boardIds") or []) + add))
            out["boardIds"] = [x for x in boards if x not in rm]
        if "favorite" in b:
            fav = set(cur.get("favoritedBy") or [])
            out["favoritedBy"] = sorted(fav | {g.user["uid"]}) if b["favorite"] else sorted(fav - me)
        if "notes" in b:
            out["notes"] = str(b["notes"])[:5000]
        return out

    d = store.modify_ad(key, change)
    return jsonify(ad=store.public_ad(d, g.user))


@app.delete("/api/ads/<key>")
@require_user
def ad_delete(key):
    if not KEY_RE.match(key) or not store.get_ad(key):
        return bad("Not found", 404)
    store.update_ad(key, {"deleted": True, "deletedBy": g.user["email"]})
    return jsonify(ok=True)


@app.get("/api/public/ads/<key>")
def public_ad(key):
    if not KEY_RE.fullmatch(key):
        return bad("Not found", 404)
    ad = store.shared_ad(key)
    if ad is None:
        return bad("This link is off or does not exist", 404)
    return jsonify(ad=ad)


@app.post("/api/ads/<key>/media/<mid>")
@require_user
def ad_media_upload(key, mid):
    if not KEY_RE.match(key) or not re.match(r"^(avatar|[vip]\d{1,2})$", mid):
        return bad("Bad id")
    try:
        ad = service.attach_upload(key, mid, request.stream, request.content_type or "", g.user)
    except media.MediaTooLarge:
        return bad("File too large", 413)
    except KeyError:
        return bad("Not found", 404)
    except ValueError as e:
        return bad(str(e))
    return jsonify(ad=ad)


@app.post("/api/ads/<key>/transcribe")
@require_user
def ad_transcribe(key):
    d = store.get_ad(key)
    if not d:
        return bad("Not found", 404)
    import time as _t
    store.update_ad(key, {"transcript": {"status": "pending", "queuedAt": _t.time()}})
    transcribe.enqueue(key)
    return jsonify(ok=True)


# ---------------------------------------------------------------- folders and boards

@app.get("/api/tree")
@require_user
def tree():
    view = request.args.get("view")
    if view == "counts":
        return _tree_counts_response()
    if view is not None:
        return bad("Invalid tree view")
    defer_counts = request.args.get("deferCounts") == "1"
    return jsonify(nodes=store.list_nodes(defer_counts=defer_counts))


def _tree_counts_response():
    ids = request.args.getlist("id")
    if len(ids) > 100 or any(not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", node_id) for node_id in ids):
        return bad("Invalid board list")
    return jsonify(counts=store.board_counts(ids))


@app.get("/api/tree/counts")
@require_user
def tree_counts():
    return _tree_counts_response()


@app.post("/api/nodes")
@require_user
def node_create():
    b = request.get_json(silent=True) or {}
    kind = b.get("type")
    name = str(b.get("name") or "").strip()[:NAME_MAX]
    if b.get("parentId") is not None and not isinstance(b.get("parentId"), str):
        return bad("parentId must be a string or null")
    if kind not in ("folder", "board") or not name:
        return bad("type must be folder or board, and name is required")
    try:
        n = store.create_node(kind, name, b.get("parentId") or None, g.user)
    except ValueError as e:
        return bad(str(e))
    return jsonify(node={"id": n["id"], "type": kind, "name": name, "parentId": n["parentId"], "order": n["order"], "count": 0 if kind == "board" else None})


@app.patch("/api/nodes/<nid>")
@require_user
def node_update(nid):
    b = request.get_json(silent=True) or {}
    fields = {}
    if "name" in b:
        name = str(b["name"] or "").strip()[:NAME_MAX]
        if not name:
            return bad("Name is required")
        fields["name"] = name
    if "parentId" in b:
        if b["parentId"] is not None and not isinstance(b["parentId"], str):
            return bad("parentId must be a string or null")
        fields["parentId"] = b["parentId"]
    if "order" in b:
        try:
            fields["order"] = float(b["order"])
        except (TypeError, ValueError):
            return bad("order must be a number")
    try:
        n = store.update_node(nid, fields)
    except KeyError:
        return bad("Not found", 404)
    except ValueError as e:
        return bad(str(e))
    return jsonify(node={"id": nid, "type": n["type"], "name": n["name"], "parentId": n.get("parentId"), "order": n.get("order")})


@app.delete("/api/nodes/<nid>")
@require_user
def node_delete(nid):
    try:
        store.delete_node(nid)
    except KeyError:
        return bad("Not found", 404)
    return jsonify(ok=True)


@app.post("/api/nodes/<nid>/share")
@require_user
def node_share(nid):
    b = request.get_json(silent=True) or {}
    try:
        s = store.set_share(nid, bool(b.get("enabled", True)), g.user)
    except KeyError:
        return bad("Not found", 404)
    return jsonify(share=s)


@app.get("/api/public/boards/<token>")
def public_board(token):
    if not re.match(r"^[A-Za-z0-9_-]{16,64}$", token):
        return bad("Not found", 404)
    res = store.shared_board(token)
    if not res:
        return bad("This link is off or does not exist", 404)
    return jsonify(res)


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", "8080")), debug=False)
