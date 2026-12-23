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
tap_until 'id="try-demo"' 'label="Reminders"'
# The demo has a board too ("My Decks"); scroll back up to the lists afterwards.
ad scroll down 0.6 --until 'role=text label="Launch Plan"' --max-passes 4 > /dev/null \
  || { echo "FAIL: no demo board on Home" >&2; shot "fail"; exit 1; }
ad scroll top > /dev/null
shot 02-lists

step "Nested list renders"
ad press 'label="Reminders"' --settle > /dev/null
# Rows are addressed by their complete buttons (check-<uid>); Text testIDs don't reach the AX tree.
ad wait 'id="check-demo-compare-prices"' 10000
for uid in plan-trip book-hotel pack-bags pay-rent groceries call-dentist; do visible "id=\"check-demo-$uid\""; done
visible 'label="Complete “Compare prices”"'
ad wait absent 'id="check-demo-old-task"' 5000 # completed tasks are hidden by default
shot 03-demo-list

step "Add a task with the + button; Return opens the next row; Backspace removes it"
ad press 'id="add-task"' --settle > /dev/null
ad type "buy stamps" # typed as is: no autocapitalisation
ad keyboard enter
ad wait 'label="Complete “buy stamps”"' 5000 # Return saved the row and opened an empty draft below
shot 04-added
ad press 'label="delete"' --settle > /dev/null # Backspace on the empty row: row goes, "buy stamps" edits
shot 05-backspace
ad keyboard enter # Return at the end of "buy stamps": a new empty row again
ad keyboard enter # Return on the empty row ends editing
ad wait 'text="buy stamps"' 5000

step "Search this list: the bottom field filters, Cancel restores"
ad press 'id="list-search"' --settle > /dev/null
ad wait 'id="list-search-field"' 5000
ad type "stamps"
ad wait absent 'id="check-demo-groceries"' 5000
visible 'label="Complete “buy stamps”"'
shot 05b-search
ad press 'id="list-search-cancel"' --settle > /dev/null
ad wait 'id="check-demo-groceries"' 5000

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
# Leave demo is the last row of Home, below My Lists, My Decks and My Tags.
ad scroll down 0.6 --until 'label="Leave demo"' --max-passes 8 > /dev/null \
  || { echo "FAIL: no Leave demo button" >&2; shot "fail"; exit 1; }
ad press 'label="Leave demo"' --settle > /dev/null
# It asks first ("Leave the demo?"). Alert buttons may be missing from the accessibility tree: tap the
# trailing (destructive) button by the alert's frame, as e2e/lib.sh alert_confirm does.
ad wait 'role=group label="Leave the demo?"' 8000 > /dev/null || { echo "FAIL: no Leave the demo? alert" >&2; shot "fail"; exit 1; }
if ! { ad press 'role=button label="Leave Demo"' > /dev/null 2>&1 && ad wait 'id="try-demo"' 4000 > /dev/null 2>&1; }; then
  read -r x y < <(ad get attrs 'role=group label="Leave the demo?"' \
    | node -e 'const r=JSON.parse(require("fs").readFileSync(0,"utf8")).rect;console.log(Math.round(r.x+r.width*0.73),Math.round(r.y+r.height-40))')
  ad press "$x" "$y" > /dev/null
fi
ad wait 'id="try-demo"' 10000
shot 08-left

printf '\nPASS: demo smoke test\n'
