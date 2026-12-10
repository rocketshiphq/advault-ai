import importlib.util
from pathlib import Path

spec = importlib.util.spec_from_file_location("export", Path(__file__).resolve().parents[1] / "export-open-source.py")
export = importlib.util.module_from_spec(spec)
spec.loader.exec_module(export)


def test_allowlist_keeps_private_material_out():
    for name in ("organization.json", "scripts/export-denylist.txt", "HANDOFF.md", "VERIFICATION.md", "docs/INTERNAL.md",
                 "research/REA_FINDINGS.md", "verification/web/log.txt", "store/promo-tile-440x280.png",
                 "imports/export.json", "tools/e2e/e2e-web.mjs", "tools/cleanup_e2e.py", "firebase.json", ".firebaserc", "firebase/cors.json", "web/organization.mjs",
                 "web/privacy.html", "dist/extension/manifest.json", "backend/.venv/bin/python", ".env"):
        assert not export.included(name), name
    for name in ("README.md", "LICENSE", "organization.example.json", "backend/main.py", "backend/advault/auth.py",
                 "web/app.js", "web/privacy.template.html", "extension/manifest.json", "firebase/firestore.rules",
                 "firebase.template.json", "scripts/organization.py", "extension/test/fixtures/library-detail.json"):
        assert export.included(name), name


def test_markers_cover_every_configured_value(monkeypatch):
    config = b'{"allowedEmailDomain": "corp.example", "apiBaseURL": "https://api.corp.example", "gcp": {"region": "us-central1"},' \
             b' "webOrigins": ["https://site.corp.example"], "apps": [{"url": "https://other.corp.example/"}],' \
             b' "workspaceApps": [{"name": "AdVault", "url": "https://tools.corp.example/"}]}'
    monkeypatch.setattr(export, "blob", lambda commit, name: {"organization.json": config,
                                                               "scripts/export-denylist.txt": b"# people\nAlice\n"}.get(name))
    found = export.markers("HEAD")
    hits = lambda text: {key for key, pattern in found if pattern.search(text)}
    assert hits("mail me at a@corp.example") == {"allowedEmailDomain"}
    assert "apiBaseURL" in hits("see api.corp.example")
    assert "webOrigins" in hits("open https://site.corp.example/x")
    assert "apps.url" in hits("other.corp.example")
    assert "workspaceApps.url" in hits("tools.corp.example") and not hits("AdVault")
    assert hits("Thanks, alice!") == {"denylist"}
    assert not hits("region us-central1")


def test_private_edition_blocks_are_removed_and_markers_must_balance():
    begin, end = "PRIVATE-EDITION-" + "BEGIN", "PRIVATE-EDITION-" + "END"
    source = f"keep\n# {begin} feature\nsecret()\n# {end}\nalso keep\n".encode()
    assert export.strip_private("a.py", source) == b"keep\nalso keep\n"
    assert export.strip_private("a.py", b"untouched\r\n") == b"untouched\r\n"
    for broken in (f"# {begin}\nx\n", f"# {end}\n", f"# {begin}\n# {begin}\n# {end}\n"):
        try:
            export.strip_private("a.py", broken.encode())
        except ValueError:
            continue
        raise AssertionError(broken)
