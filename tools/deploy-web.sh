#!/usr/bin/env bash
# Package the extension into the website's downloads, then deploy hosting (AdVault site only).
# The Chrome Web Store is the primary install channel (see docs/CHROME_WEB_STORE.md). The zip published here
# is only the manual / developer fallback.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=$(tools/package-extension.sh); ZIP=$(printf "%s\n" "$OUT" | sed -n 1p)
mkdir -p web/downloads
cp "$ZIP" web/downloads/advault-extension.zip
firebase deploy --project "$(python3 scripts/organization.py get gcp.project)" --only hosting:advault
