"""Firebase ID token check, restricted to verified Google accounts on the organization's email domain."""
from __future__ import annotations

from functools import wraps

import firebase_admin
from firebase_admin import auth as fb_auth
from flask import g, jsonify, request

from .organization import setting

ALLOWED_DOMAIN = setting("ADVAULT_DOMAIN", "allowedEmailDomain").lower()
PROJECT = setting("GOOGLE_CLOUD_PROJECT", "gcp.project")

if not firebase_admin._apps:
    firebase_admin.initialize_app(options={"projectId": PROJECT} if PROJECT else None)


def check_token(token: str) -> dict:
    claims = fb_auth.verify_id_token(token, clock_skew_seconds=10)
    email = (claims.get("email") or "").lower()
    if not ALLOWED_DOMAIN or not claims.get("email_verified") or not email.endswith("@" + ALLOWED_DOMAIN):
        raise PermissionError("Only verified @%s accounts can use AdVault" % ALLOWED_DOMAIN)
    return {"uid": claims["uid"], "email": email, "name": claims.get("name") or email.split("@")[0],
            "picture": claims.get("picture", "")}


def require_user(fn):
    @wraps(fn)
    def wrapper(*a, **kw):
        h = request.headers.get("Authorization", "")
        if not h.startswith("Bearer "):
            return jsonify(error="Sign in required"), 401
        try:
            g.user = check_token(h[7:])
        except PermissionError as e:
            return jsonify(error=str(e)), 403
        except Exception:
            return jsonify(error="Invalid or expired session"), 401
        return fn(*a, **kw)
    return wrapper
