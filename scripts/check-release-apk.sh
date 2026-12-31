#!/usr/bin/env bash
# Fails if a built Forgor.apk contains the development tools or their settings, or asks for more than
# the app needs. The Android counterpart of check-release-app.sh.
# Usage: scripts/check-release-apk.sh path/to/Forgor.apk
set -euo pipefail
apk=$(realpath "$1")
cd "$(dirname "$0")/.."
tools=$(find "${ANDROID_HOME:-$HOME/Android/Sdk}/build-tools" -mindepth 1 -maxdepth 1 -name '[0-9]*' | sort -V | tail -n 1)

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
unzip -q "$apk" -d "$work/apk"
test -s "$work/apk/assets/index.android.bundle" || { echo "No JavaScript in $apk"; exit 1; }
"$tools/aapt2" dump badging "$apk" > "$work/badging"
"$tools/aapt2" dump xmltree --file AndroidManifest.xml "$apk" > "$work/manifest"

python3 -I - "$work" app.json <<'PY'
import json, pathlib, re, sys
work = pathlib.Path(sys.argv[1])
own = json.loads(pathlib.Path(sys.argv[2]).read_text())['expo']
manifest = (work / 'manifest').read_text()
badging = (work / 'badging').read_text()
dex = b''.join(f.read_bytes() for f in sorted((work / 'apk').glob('classes*.dex')))
bundle = (work / 'apk/assets/index.android.bundle').read_bytes()

schemes = set(re.findall(r':scheme\([^)]*\)="([^"]*)"', manifest))
permissions = set(re.findall(r"^uses-permission[^:]*: name='([^']*)'", badging, re.M))
package = own['android']['package']
# A new one is a decision: add it here, or block it in app.json (`blockedPermissions`).
known = {'android.permission.INTERNET', 'android.permission.ACCESS_WIFI_STATE', 'android.permission.ACCESS_NETWORK_STATE',
         package + '.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION'}
tools = re.compile(rb'devlauncher|devmenu|dev-launcher|dev-menu', re.I)
found = sorted({m.decode() for m in re.findall(rb'Lexpo/modules/dev[a-z]+/[\w/]*', dex)})[:20]
checks = {
    "the app's own code was read": ('L' + package.replace('.', '/') + '/MainActivity;').encode() in dex,
    'one launcher activity, the app\'s own': re.findall(r"^launchable-activity: name='([^']*)'", badging, re.M) == [package + '.MainActivity'],
    "the app's own URL scheme is there": own['scheme'] in schemes,
    'no exp+ URL scheme': not any(s.startswith('exp') for s in schemes),
    'no development tools in the manifest': not tools.search(manifest.encode()),
    'no development tools in the code': not found,
    'no Swift add-on or development client in the JavaScript': not re.search(rb'NativeDrag|ExpoDevLauncher|ExpoDevMenu', bundle),
    'not debuggable': 'application-debuggable' not in badging,
    'only known permissions: ' + (', '.join(sorted(permissions - known)) or 'no others'): permissions <= known,
}
for name, passed in checks.items():
    print('ok    ' if passed else 'FAILED', name)
for name in found:
    print('      ', name)
sys.exit(not all(checks.values()))
PY
