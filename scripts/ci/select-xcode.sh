#!/usr/bin/env bash
# Pick the newest installed Xcode 26.x (iOS 26 SDK); fall back to the default Xcode.
set -euo pipefail
mkdir -p artifacts
ls -d /Applications/Xcode*.app | tee artifacts/xcode-installed.txt
XC=$(ls -d /Applications/Xcode_26*.app 2>/dev/null | sort -V | tail -1 || true)
if [[ -n "${XC}" ]]; then
  sudo xcode-select -s "${XC}/Contents/Developer"
fi
{ xcodebuild -version; xcrun simctl list runtimes; sw_vers; sysctl -n machdep.cpu.brand_string; } | tee artifacts/toolchain.txt
