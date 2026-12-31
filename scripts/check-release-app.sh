#!/usr/bin/env bash
# Fails if a built Forgor.app contains the development tools or their settings. For macOS.
# Usage: scripts/check-release-app.sh path/to/Forgor.app
set -euo pipefail
app=$(cd "$1" && pwd)
cd "$(dirname "$0")/.."

test -s "$app/main.jsbundle" || { echo "No main.jsbundle in $app"; exit 1; }
symbols=$(mktemp)
nm "$app/Forgor" > "$symbols"
strings - "$app/Forgor" >> "$symbols"
echo "Read $(find "$app" | wc -l) files and $(wc -l < "$symbols") symbols and strings"
test -s "$symbols" || { echo "No symbols read"; exit 1; }
found=$(find "$app" -iname '*dev-launcher*' -o -iname '*dev-menu*' -o -iname '*DevLauncher*')
found+=$(grep EXDevLauncher "$symbols" | head -40 || true)
test -z "$found" || { echo "$found"; exit 1; }
echo 'No development tools'

python3 - "$app/Info.plist" <<'PY'
import json, plistlib, sys
with open(sys.argv[1], 'rb') as file:
    info = plistlib.load(file)
with open('app.json') as file:
    own = json.load(file)['expo']['scheme']
schemes = [s for t in info.get('CFBundleURLTypes', []) for s in t.get('CFBundleURLSchemes', [])]
checks = {
    'MinimumOSVersion is 26.0': info.get('MinimumOSVersion') == '26.0',
    "the app's own URL scheme is there": own in schemes,
    'no exp+ URL scheme': not any(s.startswith('exp+') for s in schemes),
    'no NSBonjourServices': 'NSBonjourServices' not in info,
    'no NSLocalNetworkUsageDescription': 'NSLocalNetworkUsageDescription' not in info,
}
for name, passed in checks.items():
    print('ok    ' if passed else 'FAILED', name)
sys.exit(not all(checks.values()))
PY
