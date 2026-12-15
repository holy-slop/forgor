#!/usr/bin/env bash
# Create + boot an iPhone on the newest iOS 26.x runtime (fallback: newest iOS runtime).
set -euo pipefail
mkdir -p artifacts
RUNTIME=$(xcrun simctl list runtimes -j | python3 -c '
import json,sys
rs=[r for r in json.load(sys.stdin)["runtimes"] if r["isAvailable"] and r["platform"]=="iOS"]
def ver(r): return tuple(int(x) for x in r["version"].split("."))
ios26=[r for r in rs if r["version"].startswith("26.")]
pick=max(ios26 or rs, key=ver)
print(pick["identifier"])')
DEVTYPE=$(xcrun simctl list devicetypes -j | python3 -c '
import json,sys,os
want=os.environ.get("DEVICE_NAME","iPhone 17 Pro")
ds=json.load(sys.stdin)["devicetypes"]
m=[d for d in ds if d["name"]==want] or [d for d in ds if d["name"].startswith("iPhone") and "Pro" in d["name"]]
print(m[-1]["identifier"])')
echo "runtime=${RUNTIME} devicetype=${DEVTYPE}" | tee artifacts/simulator.txt
UDID=$(xcrun simctl create "Spike iPhone" "${DEVTYPE}" "${RUNTIME}")
echo "SIM_UDID=${UDID}" >> "${GITHUB_ENV:-/dev/null}"
xcrun simctl boot "${UDID}"
xcrun simctl bootstatus "${UDID}" -b
xcrun simctl ui "${UDID}" appearance light
# Fixed status bar for clean screenshots.
xcrun simctl status_bar "${UDID}" override --time "9:41" --batteryState charged --batteryLevel 100 --cellularBars 4 --wifiBars 3 || true
xcrun simctl install "${UDID}" "${APP_PATH}"
xcrun simctl list devices booted | tee -a artifacts/simulator.txt
