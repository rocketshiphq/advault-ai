"""Run every test against tests/organization.json (example values), never a deployment's configuration."""
import os
from pathlib import Path

os.environ["ADVAULT_ORGANIZATION_FILE"] = str(Path(__file__).with_name("organization.json"))
for _name in ("GOOGLE_CLOUD_PROJECT", "ADVAULT_DB", "ADVAULT_BUCKET", "ADVAULT_DOMAIN", "ADVAULT_SERVICE_URL",
              "ADVAULT_WEB_ORIGINS", "ADVAULT_EXTRA_GCS_BUCKETS"):
    os.environ.pop(_name, None)
