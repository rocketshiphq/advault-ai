#!/usr/bin/env bash
# Build dist/advault-extension-<version>.zip for "Load unpacked" testing and Chrome Web Store upload.
# The extension is configured from the organization configuration (scripts/organization.py render).
set -euo pipefail
cd "$(dirname "$0")/.."
python3 scripts/organization.py render >/dev/null
V=$(python3 -I -c 'import json;print(json.load(open("dist/extension/manifest.json"))["version"])')
OUT="dist/advault-extension-$V.zip"
rm -f "$OUT"
(cd dist/extension && zip -qr "../../$OUT" manifest.json icons popup src -x '*.DS_Store')
echo "$OUT"
unzip -l "$OUT" | tail -1
