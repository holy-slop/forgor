#!/usr/bin/env bash
# Home -> list -> add via + and the keyboard -> details: due date and repeat -> back -> complete.
source "$(dirname "$0")/../lib.sh"
ensure_home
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
tap_trailing 'role=popupbutton label="Repeat, Never"'; hide_keyboard; press 'id="repeat-option-daily" || label="Daily"'
visible 'role=popupbutton label="Repeat, Daily"'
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
visible 'id="home-add"'
delete_list "e2e tasks $RUN"
printf '\nPASS: %s\n' "$FLOW"
