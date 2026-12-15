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
# Tap until the expected element shows up. The first screen is drawn before JS is ready
# (Expo Go especially), so an early tap can be lost.
tap_until() {
  for _ in 1 2 3 4 5; do
    ad press "$1" > /dev/null 2>&1 || true
    if ad wait "$2" 4000 > /dev/null 2>&1; then return 0; fi
  done
  echo "FAIL: $1 did not lead to $2" >&2; shot "fail"; exit 1
}

step "Launch"
if [[ -n "${E2E_OPEN_URL:-}" ]]; then
  # Expo Go: the session already opened the project with launch arguments that hide the dev-menu
  # button; a relaunch would lose them (and the button covers the More menu).
  ad open "$APP_ID" --platform ios --no-snapshot
else
  ad open "$APP_ID" --platform ios --relaunch --no-snapshot
fi
ad wait 'id="try-demo"' 60000
shot 01-login

step "Open the demo"
tap_until 'id="try-demo"' 'label="Demo, editable"'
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

step "Add a task with the + button; Return opens the next row; Backspace removes it"
ad press 'id="add-task"' --settle > /dev/null
ad type "buy stamps" # the first letter is capitalised like iOS sentence case
ad keyboard enter
ad wait text "9 tasks · saved" 5000 # the new empty row is a draft and not counted
shot 04-added
ad press 'label="delete"' --settle > /dev/null # Backspace on the empty row: row goes, "Buy stamps" edits
shot 05-backspace
ad keyboard enter # Return at the end of "Buy stamps": a new empty row again
ad keyboard enter # Return on the empty row ends editing
ad wait 'text="Buy stamps"' 5000
ad wait text "9 tasks · saved" 5000

step "Complete a task: it lingers, then hides"
ad press 'id="check-demo-groceries"' > /dev/null
ad wait absent 'id="check-demo-groceries"' 5000
shot 06-completed

step "Show Completed"
ad press 'label="More"' --settle > /dev/null
ad press 'label="Show Completed"' --settle > /dev/null
ad wait 'label="Mark “Groceries” as not completed"' 5000
visible 'id="check-demo-old-task"'
shot 07-show-completed

step "Leave the demo"
ad press 'label="Lists"' --settle > /dev/null
ad press 'label="Leave demo"' --settle > /dev/null
ad wait 'id="try-demo"' 10000
shot 08-left

printf '\nPASS: demo smoke test\n'
