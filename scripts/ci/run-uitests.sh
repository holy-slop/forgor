#!/usr/bin/env bash
# Long-press-drag gestures via XCUITest (Maestro's swipe has no initial hold).
set -uo pipefail
ROOT=$(pwd)
OUT="${ROOT}/artifacts"
mkdir -p "${OUT}/screenshots" "${OUT}/uitests"
brew list xcodegen >/dev/null 2>&1 || brew install xcodegen >/dev/null
cd "${ROOT}/ci-uitests" && xcodegen generate --quiet
TEST_RUNNER_SHOT_DIR="${OUT}/screenshots" xcodebuild test \
  -project DragDriver.xcodeproj -scheme DragDriverUITests \
  -destination "id=${SIM_UDID}" \
  -resultBundlePath "${OUT}/uitests/DragDriver.xcresult" \
  CODE_SIGNING_ALLOWED=NO > "${OUT}/uitests/xcodebuild-test.log" 2>&1
echo "uitests exit=$?" | tee -a "${OUT}/flows-summary.txt"
grep -E "Test Case|error:|XCTAssert|failed" "${OUT}/uitests/xcodebuild-test.log" | tail -40
# Export attachments too, in case the runner could not write to the host path.
xcrun xcresulttool export attachments --path "${OUT}/uitests/DragDriver.xcresult" --output-path "${OUT}/uitests/attachments" >/dev/null 2>&1 || true
exit 0
