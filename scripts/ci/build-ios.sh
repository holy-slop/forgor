#!/usr/bin/env bash
set -euo pipefail
mkdir -p artifacts
WS=$(ls -d ios/*.xcworkspace | head -1)
SCHEME=$(basename "${WS}" .xcworkspace)
echo "workspace=${WS} scheme=${SCHEME}"
start=$(date +%s)
set +e
xcodebuild \
  -workspace "${WS}" \
  -scheme "${SCHEME}" \
  -configuration Release \
  -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath build \
  ARCHS=arm64 ONLY_ACTIVE_ARCH=YES CODE_SIGNING_ALLOWED=NO \
  build > artifacts/xcodebuild.log 2>&1
status=$?
set -e
end=$(date +%s)
echo "xcodebuild exit=${status} seconds=$((end - start))" | tee artifacts/build-time.txt
grep -E "error:|warning: .*ExpoUI|BUILD (SUCCEEDED|FAILED)" artifacts/xcodebuild.log | tail -80 || true
if [[ ${status} -ne 0 ]]; then tail -150 artifacts/xcodebuild.log; exit ${status}; fi
APP=$(ls -d build/Build/Products/Release-iphonesimulator/*.app | head -1)
echo "APP_PATH=${APP}" >> "${GITHUB_ENV:-/dev/null}"
du -sh "${APP}"
