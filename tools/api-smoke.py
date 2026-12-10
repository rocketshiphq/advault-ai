"""Sign in as the disposable test user and exercise the API. Usage: api-smoke.py <fixture-key> [fixture-file]

The API and Firebase web key come from the organization configuration (scripts/organization.py); the test
user's {"email", "password"} from ~/.config/advault/e2e-user.json."""
import json, sys, time, urllib.request, pathlib
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "scripts"))
import organization  # noqa: E402
_ORG = organization.load()
API = organization.lookup(_ORG, "apiBaseURL", "")
KEY = organization.lookup(_ORG, "firebase.apiKey", "")
cred = json.loads((pathlib.Path.home() / ".config/advault/e2e-user.json").read_text())

def call(method, url, body=None, tok=None, raw=False):
    req = urllib.request.Request(url, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={**({"Content-Type": "application/json"} if body is not None else {}), **({"Authorization": "Bearer " + tok} if tok else {})})
    try:
        with urllib.request.urlopen(req, timeout=300) as r:
            return r.status, (r.read() if raw else json.loads(r.read() or b"{}")), dict(r.headers)
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()[:500], {}

def token():
    s, d, _ = call("POST", f"https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key={KEY}", {**cred, "returnSecureToken": True})
    return d["idToken"]

if __name__ == "__main__":
    tok = token()
    fx = json.loads(pathlib.Path(sys.argv[2] if len(sys.argv) > 2 else "backend/tests/fixtures/meta_ads.json").read_text())
    s, tree, _ = call("GET", f"{API}/api/tree", tok=tok); print("tree", s, len(tree.get("nodes", [])))
    board = next((n for n in tree["nodes"] if n["name"] == "E2E Test Board"), None)
    if not board:
        s, d, _ = call("POST", f"{API}/api/nodes", {"type": "board", "name": "E2E Test Board"}, tok); board = d["node"]; print("created board", s)
    t0 = time.time()
    s, d, _ = call("POST", f"{API}/api/ads/save", {"platform": "meta", "payload": fx[sys.argv[1]], "boardIds": [board["id"]]}, tok)
    print("save", s, round(time.time() - t0, 1), "s")
    if s != 200: print(d); sys.exit(1)
    ad = d["ad"]; print(ad["key"], ad["format"], ad["mediaStatus"], "failed:", d["failed"])
    for m in ad["media"]:
        print(" ", m["id"], m["kind"], m.get("status"), m.get("contentType"), m.get("bytes"), (m.get("error") or "")[:120])
        if m.get("url"):
            st, body, h = call("GET", m["url"], raw=True); print("    fetch", st, h.get("Content-Type"), len(body))
