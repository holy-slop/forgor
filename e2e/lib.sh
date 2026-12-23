#!/usr/bin/env bash
# Shared helpers for the demo-mode E2E flows (agent-device on an Expo Simulators session).
# Source it: `source "$(dirname "$0")/../lib.sh"`. Demo mode only: no server, no credentials.
#   E2E_APP_ID    app id to open (default host.exp.Exponent = Expo Go)
#   E2E_OPEN_URL  set when testing through Expo Go (no relaunch, keeps its launch arguments)
#   E2E_OUT       screenshot directory (default e2e-output)
set -euo pipefail

APP_ID="${E2E_APP_ID:-host.exp.Exponent}"
OUT="${E2E_OUT:-e2e-output}"
AGENT_DEVICE="${AGENT_DEVICE:-agent-device@0.22.4}"
RUN="${E2E_RUN:-$(date +%H%M%S)}" # unique titles: demo data persists between flows in one session
FLOW="$(basename "${0%.sh}")"
mkdir -p "$OUT"

ad() { npx --yes eas-cli@latest simulator:exec npx --yes "$AGENT_DEVICE" "$@"; }
step() { printf '\n== [%s] %s\n' "$FLOW" "$*"; }
shot() { ad screenshot "$OUT/$FLOW-$1.png" > /dev/null; echo "screenshot $FLOW-$1.png"; }
fail() { echo "FAIL [$FLOW]: $*" >&2; ad screenshot "$OUT/$FLOW-FAIL.png" > /dev/null 2>&1 || true; exit 1; }
visible() { ad wait "$1" 8000 > /dev/null 2>&1 || fail "not visible: $1"; }
absent() { ad wait absent "$1" "${2:-8000}" > /dev/null 2>&1 || fail "still visible: $1"; }
press() { ad press "$1" --settle > /dev/null || fail "press $1"; }
# Tap until the expected element shows up (the first taps on a fresh Expo Go session can be lost).
tap_until() {
  for _ in 1 2 3 4 5; do
    ad press "$1" > /dev/null 2>&1 || true
    if ad wait "$2" 4000 > /dev/null 2>&1; then return 0; fi
  done
  fail "$1 did not lead to $2"
}
# Opening a SwiftUI Menu raises the software keyboard in the simulator: hide it before menu items.
hide_keyboard() { ad keyboard dismiss > /dev/null 2>&1 || true; }
# Menu button, then an item of it.
menu_item() { press "$1"; hide_keyboard; press "$2"; }
# Each alternative needs its own role because the navigation title can share the label.
BACK_SELECTOR='role=button label="Back" || role=button label="Lists" || role=button label="Launch Plan"'
back() { press "$BACK_SELECTOR"; }

# Type a title into the focused new row. Wait for focus first: an unfocused draft row is the
# open bug P10 (empty rows persisting), so the flows never type blind.
type_title() {
  ad wait 'focused=true editable=true' 8000 > /dev/null 2>&1 || fail "new row did not take focus"
  ad type "$1"
}

# Start of every flow: open the demo if needed, then dismiss sheets and go back to Home.
ensure_home() {
  if [[ -z "${E2E_STARTED:-}" ]]; then
    if [[ -n "${E2E_OPEN_URL:-}" ]]; then ad open "$APP_ID" --platform ios --no-snapshot
    else ad open "$APP_ID" --platform ios --relaunch --no-snapshot; fi
  fi
  ad wait 'id="try-demo" || id="home-menu" || id="home-edit-done" || label="Lists" || id="details-discard" || id="details-cancel" || id="card-discard" || id="card-cancel" || id="settings-cancel" || id="tag-cancel" || label="Close"' 60000 > /dev/null || fail "app did not show login or Home"
  if ad is visible 'id="try-demo"' > /dev/null 2>&1; then tap_until 'id="try-demo"' 'id="home-menu"'; fi
  for _ in 1 2 3 4 5 6; do
    ad press 'label="Dismiss"' > /dev/null 2>&1 || true # a dev-only LogBox error screen, if any
    # leave Home's Edit mode (a failed flow may have left it on): Done replaces the ••• menu
    if ad is visible 'id="home-edit-done"' > /dev/null 2>&1; then ad press 'id="home-edit-done"' > /dev/null 2>&1 || true; fi
    if ad is visible 'id="home-menu"' > /dev/null 2>&1; then
      ad scroll top > /dev/null 2>&1 || true # tiles and boards are at the top
      return 0
    fi
    # a details or settings sheet with unsaved changes asks before Cancel discards them ("Discard Changes")
    ad press 'id="details-discard" || id="card-discard" || id="settings-cancel-discard" || id="tag-cancel-discard" || id="cancel-new-label" || id="details-cancel" || id="card-cancel" || id="settings-cancel" || id="tag-cancel" || label="Close"' > /dev/null 2>&1 \
      || ad press "$BACK_SELECTOR" > /dev/null 2>&1 || true
    sleep 1
  done
  fail "could not get back to Home"
}

# Add a reminder in the open list with the + bubble and the keyboard flow, then end editing.
add_reminder() {
  press 'id="add-task"'
  type_title "$1"
  ad keyboard enter # Return: next empty row
  ad keyboard enter # Return on the empty row ends editing and drops it
  visible "label=\"Complete “$1”\""
}

# Details (info) buttons only show while a row is being edited: tap the row's "Edit <title>" button (FX2 label), then the info button.
open_details() {
  press "role=button label=\"Edit $1\""
  visible "label=\"Details of “$1”\""
  press "label=\"Details of “$1”\""
}

# Deck cards work like reminders: a tap on the title edits it in place, and the (i) of the row being
# edited (card-info-<id>, spoken "Details of “title”") opens the card sheet. $1 is the title button's
# spoken label (title, labels, due, comments, description), $2 the card title if that differs.
open_card() {
  local title="${2:-$1}"
  press "role=button label=\"$1\""
  visible "label=\"Details of “$title”\""
  press "label=\"Details of “$title”\""
}

# Swipe a List-view row left to reveal its trailing swipe actions. Starts near the trailing edge and
# stops short of a full swipe (a full swipe runs the first action, which may then ask first anyway).
swipe_left() {
  local json x y
  json="$(ad get attrs "$1" 2>/dev/null)" || fail "no row $1"
  read -r x y < <(node -e 'const r=JSON.parse(require("fs").readFileSync(0,"utf8")).rect;console.log(Math.round(r.x+r.width-20),Math.round(r.y+r.height/2))' <<<"$json")
  ad swipe "$x" "$y" "$((x - 160))" "$y" --settle > /dev/null || fail "swipe $1"
}

# Open a Home row by its title. Tap the title text: a plain SwiftUI button does not hit-test its
# Spacer, so a tap in the middle of the row (what `label=` resolves to) does nothing.
open_row() { reveal "role=text label=\"$1\""; tap_until "role=text label=\"$1\"" "$2"; }
# Scroll until a (possibly long-listed) element is on screen.
reveal() {
  ad is visible "$1" > /dev/null 2>&1 || ad scroll down 0.6 --until "$1" --max-passes 8 > /dev/null 2>&1 || fail "cannot reveal $1"
}

# A fresh empty list keeps new rows at the top of the screen, away from the + bubble that covers
# the info button of low rows (U3 finding), and keeps flows independent of earlier runs.
new_list() {
  menu_item 'id="home-menu"' 'id="new-list" || label="New List"'
  visible 'id="settings-name"'
  press 'id="settings-name"'
  ad type "$1"
  press 'id="settings-save"'
  reveal "label=\"$1\""
}
# Home's Edit mode: Edit is the last item of the ••• menu; Done replaces the menu while editing.
home_edit() { menu_item 'id="home-menu"' 'id="home-edit-start"'; visible 'id="home-edit-done"'; }
home_done() { press 'id="home-edit-done"'; visible 'id="home-menu"'; }
delete_list() {
  home_edit
  reveal "role=text label=\"$1\""
  press "role=text label=\"$1\""
  ad scroll down 0.6 --until 'id="settings-delete"' --max-passes 5 > /dev/null || fail "no Delete button in the settings"
  for _ in 1 2 3; do
    tap_leading 'id="settings-delete"' || true
    ad wait 'role=group label="Delete List?"' 3000 > /dev/null 2>&1 && break
  done
  alert_confirm "Delete List?"
  home_done
  absent "label=\"$1\""
}

# SwiftUI switches and menu rows report a frame as wide as the row, and a tap in the middle misses
# the control. Tap the trailing edge of the element's frame instead.
tap_trailing() {
  local json x y
  json="$(ad get attrs "$1" 2>/dev/null)" || return 1
  read -r x y < <(node -e 'const r=JSON.parse(require("fs").readFileSync(0,"utf8")).rect;console.log(Math.round(r.x+r.width-36),Math.round(r.y+r.height/2))' <<<"$json")
  ad press "$x" "$y" > /dev/null
}
# Flip a switch until the expected element appears.
switch_until() {
  for _ in 1 2 3 4; do
    tap_trailing "$1" || true
    if ad wait "$2" 3000 > /dev/null 2>&1; then return 0; fi
  done
  fail "switch $1 did not lead to $2"
}

# Same for a plain button whose label sits at the leading edge (a Spacer is not hit-tested).
tap_leading() {
  local json x y
  json="$(ad get attrs "$1" 2>/dev/null)" || return 1
  read -r x y < <(node -e 'const r=JSON.parse(require("fs").readFileSync(0,"utf8")).rect;console.log(Math.round(r.x+40),Math.round(r.y+r.height/2))' <<<"$json")
  ad press "$x" "$y" > /dev/null
}

# Confirmation alerts: the buttons repeat labels of the screen below and ids do not reach the
# accessibility tree, so tap the trailing (destructive) button by the alert group's frame.
alert_confirm() {
  local json x y
  ad wait "role=group label=\"$1\"" 8000 > /dev/null 2>&1 || fail "alert not shown: $1"
  json="$(ad get attrs "role=group label=\"$1\"" 2>/dev/null)" || fail "alert frame: $1"
  read -r x y < <(node -e 'const r=JSON.parse(require("fs").readFileSync(0,"utf8")).rect;console.log(Math.round(r.x+r.width*0.73),Math.round(r.y+r.height-40))' <<<"$json")
  ad press "$x" "$y" > /dev/null
}
