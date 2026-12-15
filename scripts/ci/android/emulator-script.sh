#!/usr/bin/env bash
# Runs on the GitHub runner host with a booted emulator (inside reactivecircus/
# android-emulator-runner). Installs the release APK, launches it, drives the
# Maestro Android flows, and captures screenshots + a screen recording of the
# 500-task fling. Never fails the job on a flow failure: the screenshots/logs
# are the deliverable.
set -uo pipefail
ROOT=$(pwd)
OUT="${ROOT}/artifacts"
SHOTS="${OUT}/screenshots"
APP="dev.spike.remindersui"
mkdir -p "${SHOTS}" "${OUT}/maestro" "${OUT}/videos"
export MAESTRO_CLI_NO_ANALYTICS=1 MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED=true
export PATH="$HOME/.maestro/bin:$PATH"

echo "== adb devices =="
adb devices

APK=$(find android/app/build/outputs/apk/release -name "*.apk" | head -1)
echo "APK=${APK}"
adb install -r "${APK}" | tee "${OUT}/adb-install.txt"

# Kill animations for deterministic, fast screenshots.
adb shell settings put global window_animation_scale 0 || true
adb shell settings put global transition_animation_scale 0 || true
adb shell settings put global animator_duration_scale 0 || true
# Surface Compose testTags to Maestro as resource-ids where supported.
adb shell settings put global debug.layout false || true

# Launch and let the JS bundle settle.
adb shell monkey -p "${APP}" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1 || \
  adb shell am start -n "${APP}/.MainActivity" >/dev/null 2>&1 || true
sleep 15
adb exec-out screencap -p > "${SHOTS}/00-launch.png" || true
maestro hierarchy > "${OUT}/hierarchy-initial.json" 2>"${OUT}/maestro/hierarchy.err" || true

summary="${OUT}/flows-summary.txt"
: > "${summary}"
for flow in "${ROOT}"/maestro/android/*.yaml; do
  name=$(basename "${flow}" .yaml)
  echo "::group::${name}"
  rec=""
  if head -1 "${flow}" | grep -q '^# record'; then
    adb shell screenrecord --time-limit 170 /sdcard/"${name}".mp4 >/dev/null 2>&1 &
    rec=$!
    sleep 1
  fi
  start=$(date +%s)
  maestro test --test-output-dir "${OUT}/maestro/${name}" "${flow}" > "${OUT}/maestro/${name}.log" 2>&1
  status=$?
  end=$(date +%s)
  adb exec-out screencap -p > "${SHOTS}/${name}--final.png" 2>/dev/null || true
  if [[ -n "${rec}" ]]; then
    adb shell killall -INT screenrecord >/dev/null 2>&1 || true
    wait "${rec}" 2>/dev/null || true
    sleep 2
    adb pull /sdcard/"${name}".mp4 "${OUT}/videos/${name}.mp4" >/dev/null 2>&1 || true
  fi
  maestro hierarchy > "${OUT}/maestro/${name}.hierarchy.json" 2>/dev/null || true
  echo "${name} exit=${status} seconds=$((end - start))" | tee -a "${summary}"
  if (( status != 0 )); then
    echo "::warning::${name} exited with status ${status}. See maestro/${name}.log in the Android artifacts."
  fi
  tail -25 "${OUT}/maestro/${name}.log" || true
  echo "::endgroup::"
done

# Look (#9): dark-mode screenshot of the default list.
adb shell cmd uimode night yes || true
adb shell am force-stop "${APP}" || true
adb shell monkey -p "${APP}" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1 || true
sleep 12
adb exec-out screencap -p > "${SHOTS}/09-look-dark.png" || true
adb shell cmd uimode night no || true
adb shell am force-stop "${APP}" || true
adb shell monkey -p "${APP}" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1 || true
sleep 12
adb exec-out screencap -p > "${SHOTS}/09-look-light.png" || true

echo "== flows summary =="
cat "${summary}" || true
# Deliverable is the screenshots; never fail the job on a flow result.
exit 0
