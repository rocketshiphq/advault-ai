"""Download public ad media and re-host it in AdVault's own bucket.

Meta/TikTok CDN links are signed and expire, so every asset is copied at save time.
Hosts are allow-listed (same idea as deconstruction-ad-library/scripts/media.py) and
redirects are re-checked, so the backend cannot be used to fetch arbitrary URLs.
"""
from __future__ import annotations

from contextlib import contextmanager
import ipaddress
import mimetypes
import os
import socket
import tempfile
from threading import BoundedSemaphore
import uuid
from urllib.parse import quote, unquote, urlsplit
import posixpath

import requests
from urllib3 import HTTPSConnectionPool
from requests.adapters import TimeoutSauce
from urllib3.exceptions import (
    ConnectTimeoutError, HTTPError as Urllib3HTTPError, MaxRetryError,
    NewConnectionError, ReadTimeoutError, SSLError as Urllib3SSLError,
)
from google.api_core.exceptions import PreconditionFailed

from .organization import setting, setting_list

BUCKET = setting("ADVAULT_BUCKET", "gcp.mediaBucket")
MAX_BYTES = min(150 * 1024 * 1024, int(os.environ.get("ADVAULT_MAX_MEDIA_BYTES", str(150 * 1024 * 1024))))
ATTACH_MAX_BYTES = 31 * 1024 * 1024
CHUNK_BYTES = 256 * 1024
UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024
# Cloud Run uses one Gunicorn worker with 16 threads and a memory-backed /tmp.
TRANSFER_CONCURRENCY = 4
TRANSFER_SLOTS = BoundedSemaphore(TRANSFER_CONCURRENCY)
TIMEOUT = (10, 60)
UA = "AdVault media copier (self-hosted)"

ALLOWED_SUFFIXES = (
    "fbcdn.net", "facebook.com", "fbsbx.com", "cdninstagram.com", "instagram.com",
    "tiktokcdn.com", "tiktokcdn-us.com", "tiktokcdn-eu.com", "tiktokv.com", "tiktokv.us", "tiktokv.eu",
    "ibyteimg.com", "byteimg.com", "ibytedtos.com", "tiktok.com", "muscdn.com", "bytecdn.cn",
    "pinimg.com", "licdn.com", "ytimg.com", "ggpht.com",
)
# Public Cloud Storage buckets whose objects may be copied (for example another tool's durable media copies).
ALLOWED_GCS_PREFIXES = tuple(f"/{b}/" for b in setting_list("ADVAULT_EXTRA_GCS_BUCKETS", "media.extraGcsBuckets"))
_extra = tuple(h.strip().lower() for h in os.environ.get("ADVAULT_EXTRA_MEDIA_HOSTS", "").split(",") if h.strip())

EXT_BY_TYPE = {
    "video/mp4": ".mp4", "video/quicktime": ".mov", "video/webm": ".webm",
    "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/gif": ".gif", "image/avif": ".avif", "image/heic": ".heic",
}


class MediaError(Exception):
    pass


class MediaTooLarge(MediaError):
    pass


class _MediaSession(requests.Session):
    def __init__(self):
        super().__init__()
        # Media hosts are contacted directly so environment proxies cannot bypass
        # the address validation performed by the pinned adapter.
        self.trust_env = False
        self.mount("https://", _PinnedHTTPSAdapter())

    def get_redirect_target(self, response):
        # Requests otherwise reads the entire redirect body to prepare Response.next,
        # even with stream=True and allow_redirects=False. The caller handles redirects.
        return None


def _public_addresses(host: str) -> list[str]:
    try:
        addresses = sorted({
            str(ipaddress.ip_address(info[4][0]))
            for info in socket.getaddrinfo(host, 443, proto=socket.IPPROTO_TCP)
        })
    except (socket.gaierror, ValueError):
        return []
    return addresses if addresses and all(ipaddress.ip_address(ip).is_global for ip in addresses) else []


class _PinnedHTTPSAdapter(requests.adapters.HTTPAdapter):
    """Connect to a validated IP while retaining the URL hostname for SNI/cert checks."""

    def send(self, request, stream=False, timeout=None, verify=True, cert=None, proxies=None):
        parsed = urlsplit(request.url)
        host = parsed.hostname
        addresses = _public_addresses(host or "")
        if not addresses:
            raise requests.exceptions.ConnectionError("Host does not resolve exclusively to public addresses")
        if not verify:
            raise requests.exceptions.SSLError("TLS verification cannot be disabled")
        if cert is not None:
            raise requests.exceptions.SSLError("Client certificates are not supported")
        request_timeout = (timeout if isinstance(timeout, TimeoutSauce) else
                           TimeoutSauce(connect=timeout[0], read=timeout[1]) if isinstance(timeout, tuple) else
                           TimeoutSauce(connect=timeout, read=timeout))
        pool = HTTPSConnectionPool(
            addresses[0], port=443, server_hostname=host, assert_hostname=host,
            cert_reqs="CERT_REQUIRED", ca_certs=verify if isinstance(verify, str) else requests.certs.where(),
            timeout=request_timeout,
        )
        try:
            headers = dict(request.headers)
            headers["Host"] = host
            raw = pool.urlopen(
                request.method, request.path_url, body=request.body,
                headers=headers, retries=False, redirect=False,
                preload_content=False, decode_content=False, timeout=request_timeout,
            )
            response = self.build_response(request, raw)
        except requests.exceptions.RequestException:
            pool.close()
            raise
        except Urllib3SSLError as error:
            pool.close()
            raise requests.exceptions.SSLError(error, request=request) from error
        except ReadTimeoutError as error:
            pool.close()
            raise requests.exceptions.ReadTimeout(error, request=request) from error
        except MaxRetryError as error:
            pool.close()
            if isinstance(error.reason, ConnectTimeoutError) and not isinstance(error.reason, NewConnectionError):
                raise requests.exceptions.ConnectTimeout(error, request=request) from error
            raise requests.exceptions.ConnectionError(error, request=request) from error
        except Urllib3HTTPError as error:
            pool.close()
            raise requests.exceptions.ConnectionError(error, request=request) from error
        except OSError as error:
            pool.close()
            raise requests.exceptions.ConnectionError(error, request=request) from error
        close = response.close

        def close_pinned_response():
            try:
                close()
            finally:
                pool.close()

        response.close = close_pinned_response
        return response


def host_allowed(url: str, extra: tuple[str, ...] = ()) -> bool:
    try:
        p = urlsplit(url)
    except ValueError:
        return False
    if p.scheme != "https" or p.username or p.password or p.port not in (None, 443):
        return False
    h = (p.hostname or "").lower()
    path = unquote(p.path)
    if ".." in path or "\\" in path or "//" in path:
        return False
    # Only the configured public buckets (ADVAULT_EXTRA_GCS_BUCKETS), never storage.googleapis.com at large.
    if h == "storage.googleapis.com":
        if not posixpath.normpath(path).startswith(ALLOWED_GCS_PREFIXES):
            return False
    elif h == "firebasestorage.googleapis.com":
        if not path.startswith(f"/v0/b/{BUCKET}/o/"):
            return False
    else:
        allowed = ALLOWED_SUFFIXES + _extra + tuple(extra)
        if not any(h == s or h.endswith("." + s) for s in allowed):
            return False
    # Validate GCS too; the adapter repeats this check and pins the actual socket.
    return bool(_public_addresses(h))


def sniff_type(head: bytes, declared: str) -> str:
    declared = (declared or "").split(";")[0].strip().lower()
    if head[4:12] in (b"ftypavif", b"ftypavis"):
        return "image/avif"
    if head[4:12] in (b"ftypheic", b"ftypheix", b"ftypmif1"):
        return "image/heic"
    if head[4:8] == b"ftyp":
        return "video/quicktime" if head[8:10] == b"qt" else "video/mp4"
    if head[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if head[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "image/webp"
    if head[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if head[:4] == b"\x1aE\xdf\xa3":
        return "video/webm"
    return declared


def matches_kind(kind: str, content_type: str) -> bool:
    return content_type.startswith("video/" if kind == "video" else "image/")


@contextmanager
def stream_response(url, *, referer=None, timeout=TIMEOUT, allow_url=None):
    headers = {"User-Agent": UA, "Accept": "*/*", "Accept-Encoding": "identity"}
    if referer:
        headers["Referer"] = referer
    with _MediaSession() as session:
        for _ in range(6):
            if allow_url is not None and not allow_url(url):
                raise MediaError(f"Host not allowed: {urlsplit(url).hostname}")
            with session.get(url, headers=headers, stream=True, timeout=timeout, allow_redirects=False) as response:
                if response.is_redirect:
                    url = requests.compat.urljoin(url, response.headers["Location"])
                    continue
                if response.status_code != 200:
                    raise MediaError(f"HTTP {response.status_code}")
                if response.headers.get("Content-Encoding", "identity").strip().lower() != "identity":
                    raise MediaError("Unsupported media content encoding")
                yield response
                return
    raise MediaError("Too many redirects")


def copy_stream(chunks, destination, max_bytes: int) -> int:
    size = 0
    for chunk in chunks:
        size += len(chunk)
        if size > max_bytes:
            raise MediaTooLarge("File too large")
        destination.write(chunk)
    return size


def download(url: str, path: str, extra_hosts: tuple[str, ...] = (), referer: str | None = None) -> str:
    """Write a bounded stream to the caller's temporary path and return the media type."""
    with stream_response(url, referer=referer, allow_url=lambda candidate: host_allowed(candidate, extra_hosts)) as response:
        with open(path, "w+b") as file:
            copy_stream(response.iter_content(CHUNK_BYTES), file, MAX_BYTES)
            file.seek(0)
            ctype = sniff_type(file.read(32), response.headers.get("Content-Type", ""))
    if not (ctype.startswith("video/") or ctype.startswith("image/")):
        raise MediaError(f"Not media: {ctype or 'unknown'}")
    return ctype


def public_url(bucket: str, path: str, token: str) -> str:
    return f"https://firebasestorage.googleapis.com/v0/b/{bucket}/o/{quote(path, safe='')}?alt=media&token={token}"


def upload_file(gcs_bucket, local_path: str, dest: str, ctype: str, cache: str = "public, max-age=31536000", *,
                create_only: bool = False) -> dict:
    token = str(uuid.uuid4())
    blob = gcs_bucket.blob(dest)
    blob.metadata = {"firebaseStorageDownloadTokens": token}
    blob.cache_control = cache
    blob.chunk_size = UPLOAD_CHUNK_BYTES
    try:
        options = {"if_generation_match": 0} if create_only else {}
        blob.upload_from_filename(local_path, content_type=ctype, **options)
    except PreconditionFailed:
        if not create_only:
            raise
        # Manual uploads use a content-bound object path. Reuse its token after a retry.
        blob.reload()
        token = blob.metadata["firebaseStorageDownloadTokens"]
    return {"path": dest, "url": public_url(gcs_bucket.name, dest, token), "contentType": ctype, "bytes": os.path.getsize(local_path)}


def object_name(key: str, mid: str, ctype: str) -> str:
    """Unique per upload: two concurrent saves of the same ad never overwrite each other's
    file (which would invalidate the other's download token)."""
    return f"ads/{key}/{mid}-{uuid.uuid4().hex[:10]}{ext_for(ctype)}"


def ext_for(ctype: str) -> str:
    return EXT_BY_TYPE.get(ctype) or mimetypes.guess_extension(ctype) or ".bin"


def rehost_item(gcs_bucket, key: str, item: dict, extra_hosts=(), referer=None) -> dict:
    """Try each source in order; returns the item updated with hosted info or an error."""
    errors = []
    for src in item.get("sources", []):
        with TRANSFER_SLOTS, tempfile.TemporaryDirectory(prefix="advault-") as tmp:
            path = os.path.join(tmp, "media")
            try:
                ctype = download(src, path, extra_hosts, referer)
                if not matches_kind(item["kind"], ctype):
                    raise MediaError(f"Received {ctype} for a {item['kind']} slot")
            except (MediaError, requests.RequestException) as e:
                errors.append(f"{urlsplit(src).hostname}: {e}")
                continue
            hosted = upload_file(gcs_bucket, path, object_name(key, item["id"], ctype), ctype)
        out = {k: v for k, v in item.items() if k != "sources"}
        out.update(hosted, status="hosted", source=src)
        return out
    out = {k: v for k, v in item.items() if k != "sources"}
    out.update({"status": "failed", "error": "; ".join(errors)[:500], "pendingSources": item.get("sources", [])[:3]})
    return out
