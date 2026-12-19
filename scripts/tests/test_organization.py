import importlib.util
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("organization", ROOT / "scripts/organization.py")
organization = importlib.util.module_from_spec(spec)
spec.loader.exec_module(organization)
EXAMPLE = json.loads((ROOT / "organization.example.json").read_text())


def test_example_is_valid():
    assert organization.problems(EXAMPLE) == []


def test_neutral_configuration_is_rejected():
    found = organization.problems({})
    assert "allowedEmailDomain must be a lowercase domain such as example.com" in found
    assert "apiBaseURL is required" in found and "firebase.apiKey is required" in found


def test_bad_urls_are_rejected():
    found = organization.problems({**EXAMPLE, "apiBaseURL": "http://api.example.com", "webOrigins": ["https://a.example.com/x"]})
    assert any(p.startswith("apiBaseURL") for p in found) and any(p.startswith("webOrigins[0]") for p in found)


def test_render_configures_extension_site_and_api(tmp_path):
    written = organization.render(EXAMPLE, out=tmp_path)
    assert "dist/extension/" in written
    manifest = json.loads((tmp_path / "dist/extension/manifest.json").read_text())
    assert manifest["host_permissions"][:2] == ["https://advault-api.example.com/*", "https://advault.example.com/*"]
    assert not any(".example.com/" in h for h in manifest["host_permissions"][2:])
    bridge = [b for b in manifest["content_scripts"] if b["js"] == ["src/content/site-bridge.js"]][0]
    assert bridge["matches"] == ["https://advault.example.com/*"]
    config = (tmp_path / "dist/extension/src/config.js").read_text()
    assert '"https://advault-api.example.com"' in config and '"example.com"' in config
    firebase = json.loads((tmp_path / "firebase.json").read_text())
    assert firebase["hosting"][0]["redirects"] == []
    assert "example-advault.firebaseapp.com" in json.dumps(firebase) and "__FIREBASE" not in json.dumps(firebase)
    assert "@example.com" in (tmp_path / "web/privacy.html").read_text()
    assert "export const organization" in (tmp_path / "web/organization.mjs").read_text()


def test_api_environment_uses_a_separator_that_allows_commas():
    env = organization.gcloud_env({**EXAMPLE, "webOrigins": ["https://a.example.com", "https://b.example.com"]})
    assert env.startswith("^##^") and "ADVAULT_WEB_ORIGINS=https://a.example.com,https://b.example.com" in env
    assert "ADVAULT_DOMAIN=example.com" in env


