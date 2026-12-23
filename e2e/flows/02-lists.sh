#!/usr/bin/env bash
# Create a list, open List Settings from its ••• menu, rename it (Edit mode) and delete it.
source "$(dirname "$0")/../lib.sh"
ensure_home
step "Create a list"
menu_item 'id="home-menu"' 'id="new-list" || label="New List"'
visible 'id="settings-name"'
press 'id="settings-name"'
ad type "e2e list $RUN"
press 'id="settings-save"'
visible 'label="e2e list '"$RUN"'"'
shot 1-created

step "List Settings from the list's ••• menu"
open_row "e2e list $RUN" 'id="add-task"'
menu_item 'id="more-menu"' 'id="list-settings"'
visible 'id="settings-name"'
shot 1b-list-settings
press 'id="settings-cancel"'
absent 'id="settings-name"'
back
visible 'id="home-menu"'

step "Rename it (Edit mode)"
home_edit
press 'role=text label="e2e list '"$RUN"'"'
visible 'id="settings-name"'
ad fill 'id="settings-name"' "e2e renamed $RUN" --settle > /dev/null
press 'id="settings-save"'
home_done
visible 'label="e2e renamed '"$RUN"'"'
absent 'label="e2e list '"$RUN"'"'
shot 2-renamed

step "Delete it"
delete_list "e2e renamed $RUN"
shot 3-deleted
printf '\nPASS: %s\n' "$FLOW"
