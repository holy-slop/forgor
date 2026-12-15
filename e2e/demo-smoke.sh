#!/usr/bin/env bash
# Demo-mode smoke test on an Expo Simulators session (iOS). No server, no credentials.
#
#   e2e/demo-smoke.sh <app-id> [output-dir]
#
# Needs a running agent-device session for this project directory (eas simulator:start ...).
# Set E2E_OPEN_URL to an exp:// URL to test through Expo Go instead of an installed build
# (app id host.exp.Exponent).
set -euo pipefail

APP_ID="${1:?usage: e2e/demo-smoke.sh <app-id> [output-dir]}"
OUT="${2:-e2e-output}"
AGENT_DEVICE="${AGENT_DEVICE:-agent-device@0.22.4}"
mkdir -p "$OUT"

ad() { npx --yes eas-cli@latest simulator:exec npx --yes "$AGENT_DEVICE" "$@"; }
step() { printf '\n== %s\n' "$*"; }
shot() { ad screenshot "$OUT/$1.png" > /dev/null; echo "screenshot $1.png"; }
visible() { ad is visible "$1" > /dev/null || { echo "FAIL: not visible: $1" >&2; shot "fail"; exit 1; }; }

step "Launch"
ad open "$APP_ID" --platform ios --relaunch --no-snapshot
if [[ -n "${E2E_OPEN_URL:-}" ]]; then ad open "$E2E_OPEN_URL" --platform ios --no-snapshot; fi
ad wait 'id="try-demo"' 60000
shot 01-login

step "Open the demo"
ad press 'id="try-demo"' --settle > /dev/null
ad wait 'label="Demo, editable"' 10000
visible 'text="Sign in to see your Deck boards."'
shot 02-lists

step "Nested list renders"
ad press 'label="Demo, editable"' --settle > /dev/null
# Rows are addressed by their complete buttons (check-<uid>); Text testIDs don't reach the AX tree.
ad wait 'id="check-demo-compare-prices"' 10000
for uid in plan-trip book-hotel pack-bags pay-rent groceries call-dentist; do visible "id=\"check-demo-$uid\""; done
visible 'label="Complete “Compare prices”"'
ad wait absent 'id="check-demo-old-task"' 5000 # completed tasks are hidden by default
ad wait text "8 tasks · saved" 5000
shot 03-demo-list

step "Add a task with Return, end editing with Return on the empty row"
ad press 'label="New Reminder"' --settle > /dev/null
ad type "Buy stamps"
ad keyboard enter
ad wait text "9 tasks · saved" 5000 # the new empty row is a draft and not counted
shot 04-added
ad keyboard enter
ad wait 'text="Buy stamps"' 5000
ad wait text "9 tasks · saved" 5000

step "Complete a task: it lingers, then hides"
ad press 'id="check-demo-groceries"' > /dev/null
ad wait absent 'id="check-demo-groceries"' 5000
shot 05-completed

step "Show Completed"
ad press 'label="More"' --settle > /dev/null
ad press 'label="Show Completed"' --settle > /dev/null
ad wait 'label="Mark “Groceries” as not completed"' 5000
visible 'id="check-demo-old-task"'
shot 06-show-completed

step "Leave the demo"
ad press 'label="Lists"' --settle > /dev/null
ad press 'label="Leave demo"' --settle > /dev/null
ad wait 'id="try-demo"' 10000
shot 07-left

printf '\nPASS: demo smoke test\n'
