#!/usr/bin/env bash
# Home -> list -> add via + and the keyboard -> details: due date and repeat -> back -> complete.
source "$(dirname "$0")/../lib.sh"
ensure_home
step "Open the Reminders list"
press 'label="Reminders"'
visible 'id="add-task"'

step "Add two reminders with the keyboard flow"
add_reminder "e2e repeat"
add_reminder "e2e done"
shot 1-added

step "Details: due date and repeat"
press 'label="Details of “e2e repeat”"'
visible 'id="due-date-toggle"'
press 'id="due-date-toggle"'
visible 'id="quick-today"'
press 'id="quick-tomorrow"'
menu_item 'id="repeat-picker" || label="Repeat"' 'id="repeat-option-daily" || label="Daily"'
visible 'id="repeat-picker" || label="Repeat"'
shot 2-details
press 'id="details-done"'
absent 'id="details-done"'
visible 'label="Details of “e2e repeat”"'

step "Complete the other reminder (it lingers, then hides)"
press 'label="Complete “e2e done”"'
absent 'label="Details of “e2e done”"' 10000
shot 3-completed

step "A repeating reminder rolls forward instead of leaving"
press 'label="Complete “e2e repeat”"'
sleep 3
visible 'label="Details of “e2e repeat”"'
back
visible 'id="home-add"'
printf '\nPASS: %s\n' "$FLOW"
