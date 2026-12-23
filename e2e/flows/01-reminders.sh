#!/usr/bin/env bash
# Home -> list -> add via + and the keyboard -> details: due date, repeat and a tag -> back -> complete
# -> rename the tag from Home's tag gear (Edit mode).
source "$(dirname "$0")/../lib.sh"
ensure_home
# "aa-" sorts the tag before the demo's tags, so its Home row is the first under My Tags (tag-0).
TAG="aa-e2e-$RUN"
RENAMED="aa-e2e-renamed-$RUN"
step "Create and open a fresh list"
new_list "e2e tasks $RUN"
open_row "e2e tasks $RUN" 'id="add-task"'

step "Add two reminders with the keyboard flow"
add_reminder "e2e repeat $RUN"
add_reminder "e2e done $RUN"
shot 1-added

step "Details: due date and repeat"
open_details "e2e repeat $RUN"
visible 'id="due-date-toggle"'
switch_until 'role=switch label="Date"' 'id="quick-today"'
press 'id="quick-tomorrow"'
ad scroll down 0.6 --until 'id="repeat-picker"' --max-passes 4 > /dev/null || fail "no Repeat row"
tap_trailing 'label="Repeat, Never"'; hide_keyboard; press 'id="repeat-option-daily" || label="Daily"'
visible 'label="Repeat, Daily"'
reveal 'id="tag-field"'
press 'id="tag-field"'
ad type "$TAG"
ad keyboard enter # Return on a new name creates the tag
visible "id=\"tag-remove-$TAG\""
shot 2-details
press 'id="details-done"'
absent 'id="details-done"'
visible 'label="Complete “e2e repeat '"$RUN"'”"'

step "Complete the other reminder (it lingers, then hides)"
press 'label="Complete “e2e done '"$RUN"'”"'
absent 'label="Complete “e2e done '"$RUN"'”"' 10000
shot 3-completed

step "A repeating reminder rolls forward instead of leaving"
press 'label="Complete “e2e repeat '"$RUN"'”"'
sleep 3
visible 'label="Complete “e2e repeat '"$RUN"'”"'
back
visible 'id="home-menu"'

step "Rename the tag from its gear in Home's Edit mode"
home_edit
reveal 'id="settings-tag-0"'
visible "id=\"settings-tag-0\" label=\"$TAG Settings\""
press 'id="settings-tag-0"'
visible 'id="tag-name"'
ad fill 'id="tag-name"' "$RENAMED" --settle > /dev/null
press 'id="tag-rename"'
alert_confirm "Rename ‘$TAG’ on 1 reminders and 0 boards?"
absent 'id="tag-name"'
reveal "label=\"$RENAMED\""
absent "label=\"$TAG\"" 3000
shot 4-tag-renamed
home_done
delete_list "e2e tasks $RUN"
printf '\nPASS: %s\n' "$FLOW"
