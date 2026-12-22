#!/usr/bin/env bash
# A dated reminder shows in Today; search finds it.
source "$(dirname "$0")/../lib.sh"
ensure_home
step "Add a reminder and date it today"
new_list "e2e today $RUN"
open_row "e2e today $RUN" 'id="add-task"'
add_reminder "e2e dated $RUN"
open_details "e2e dated $RUN"
visible 'id="due-date-toggle"'
switch_until 'role=switch label="Date"' 'id="quick-today"' # switching Date on picks today
press 'id="details-done"'
absent 'id="details-done"'
back
visible 'id="tile-today"'

step "Today shows it"
tap_until 'id="tile-today"' 'id="more-menu"'
reveal 'label="Complete “e2e dated '"$RUN"'”"'
shot 1-today
back
visible 'id="home-menu"'

step "Search finds it"
press 'role=search-field || label="Search"'
ad type "e2e dated $RUN"
visible 'label="Complete “e2e dated '"$RUN"'”"'
shot 2-search
press 'role=button label="Close"'
visible 'id="home-menu"'
delete_list "e2e today $RUN"
printf '\nPASS: %s\n' "$FLOW"
