#!/usr/bin/env bash
# Runs every flow in e2e/flows against a running Expo Simulators agent-device session.
#   e2e/run-flows.sh [flow-name-substring]
# Env: see e2e/lib.sh. Each flow is independent (starts from Home, own titles); one failing flow
# does not stop the others, but the exit code is non-zero.
set -uo pipefail
cd "$(dirname "$0")/.."
status=0
for f in e2e/flows/*${1:-}*.sh; do
  bash "$f" || { echo "FLOW FAILED: $f" >&2; status=1; }
  export E2E_STARTED=1
done
exit $status
