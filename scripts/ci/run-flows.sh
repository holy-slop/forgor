#!/usr/bin/env bash
# Runs each Maestro flow against the booted simulator. After every flow, takes the
# "final state" screenshot with `xcrun simctl io <udid> screenshot`. Flows may also take
# intermediate screenshots (Maestro `takeScreenshot`), saved into the same folder.
# Flows whose first line is `# record` are also screen-recorded (mp4).
set -uo pipefail
ROOT=$(pwd)
OUT="${ROOT}/artifacts"
SHOTS="${OUT}/screenshots"
mkdir -p "${SHOTS}" "${OUT}/maestro" "${OUT}/videos"
UDID="${SIM_UDID:?SIM_UDID not set}"
export MAESTRO_CLI_NO_ANALYTICS=1 MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED=true

# One-time: launch the app and dump the accessibility hierarchy (helps write selectors).
xcrun simctl launch "${UDID}" dev.spike.remindersui >/dev/null 2>&1 || true
sleep 6
(cd "${SHOTS}" && maestro --device "${UDID}" hierarchy > "${OUT}/hierarchy-initial.json" 2>"${OUT}/maestro/hierarchy.err") || true
xcrun simctl io "${UDID}" screenshot "${SHOTS}/00-launch.png" || true
xcrun simctl terminate "${UDID}" dev.spike.remindersui >/dev/null 2>&1 || true

if [[ -n "${FLOWS:-}" ]]; then
  list=()
  for f in ${FLOWS}; do list+=("${ROOT}/maestro/flows/${f}.yaml"); done
else
  list=("${ROOT}"/maestro/flows/*.yaml)
fi

summary="${OUT}/flows-summary.txt"
: > "${summary}"
for flow in "${list[@]}"; do
  name=$(basename "${flow}" .yaml)
  echo "::group::${name}"
  rec_pid=""
  if head -1 "${flow}" | grep -q '^# record'; then
    xcrun simctl io "${UDID}" recordVideo --codec=h264 --force "${OUT}/videos/${name}.mp4" >/dev/null 2>&1 &
    rec_pid=$!
    sleep 1
  fi
  start=$(date +%s)
  # Bound every flow (macOS has no GNU timeout; perl's alarm survives exec).
  (cd "${SHOTS}" && perl -e 'alarm shift; exec @ARGV' "${FLOW_TIMEOUT:-420}" \
      maestro --device "${UDID}" test \
      --test-output-dir "${OUT}/maestro/${name}" \
      "${flow}") > "${OUT}/maestro/${name}.log" 2>&1
  status=$?
  end=$(date +%s)
  xcrun simctl io "${UDID}" screenshot "${SHOTS}/${name}--final.png" >/dev/null 2>&1 || true
  if [[ -n "${rec_pid}" ]]; then kill -INT "${rec_pid}" 2>/dev/null; wait "${rec_pid}" 2>/dev/null; fi
  # Hierarchy at the end of each flow (debugging selectors).
  (cd "${SHOTS}" && perl -e 'alarm shift; exec @ARGV' 90 \
      maestro --device "${UDID}" hierarchy > "${OUT}/maestro/${name}.hierarchy.json" 2>/dev/null) || true
  echo "${name} exit=${status} seconds=$((end - start))" | tee -a "${summary}"
  tail -25 "${OUT}/maestro/${name}.log"
  echo "::endgroup::"
done
# Look (#9): dark appearance screenshots of the default list.
xcrun simctl ui "${UDID}" appearance dark || true
xcrun simctl terminate "${UDID}" dev.spike.remindersui >/dev/null 2>&1 || true
xcrun simctl launch "${UDID}" dev.spike.remindersui >/dev/null 2>&1 || true
sleep 6
xcrun simctl io "${UDID}" screenshot "${SHOTS}/09-look-dark.png" || true
xcrun simctl ui "${UDID}" appearance light || true
xcrun simctl terminate "${UDID}" dev.spike.remindersui >/dev/null 2>&1 || true
xcrun simctl launch "${UDID}" dev.spike.remindersui >/dev/null 2>&1 || true
sleep 6
xcrun simctl io "${UDID}" screenshot "${SHOTS}/09-look-light.png" || true
cat "${summary}"
# Do not fail the job on flow failures: the screenshots/logs are the deliverable.
exit 0
