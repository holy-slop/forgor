#!/usr/bin/env bash
# A dated reminder shows in Today; search finds it.
source "$(dirname "$0")/../lib.sh"
ensure_home
step "Add a reminder and date it today"
press 'label="Reminders"'
visible 'id="add-task"'
add_reminder "e2e dated"
press 'label="Details of “e2e dated”"'
visible 'id="due-date-toggle"'
press 'id="due-date-toggle"' # switching Date on picks today
visible 'id="quick-today"'
press 'id="details-done"'
absent 'id="details-done"'
back
visible 'id="tile-today"'

step "Today shows it"
press 'id="tile-today"'
visible 'label="Complete “e2e dated”"'
shot 1-today
back
visible 'id="home-add"'

step "Search finds it"
press 'role=search-field || label="Search"'
ad type "e2e dated"
visible 'label="Complete “e2e dated”"'
shot 2-search
printf '\nPASS: %s\n' "$FLOW"
