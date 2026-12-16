#!/usr/bin/env bash
# Create, rename and delete a list.
source "$(dirname "$0")/../lib.sh"
ensure_home
step "Create a list"
menu_item 'id="home-add" || label="Add"' 'id="new-list" || label="New List"'
visible 'id="editor-name"'
press 'id="editor-name"'
ad type "e2e list $RUN"
press 'id="editor-save"'
visible 'label="e2e list '"$RUN"'"'
shot 1-created

step "Rename it (Edit mode)"
press 'id="home-edit"'
press 'role=text label="e2e list '"$RUN"'"'
visible 'id="editor-name"'
ad fill 'id="editor-name"' "e2e renamed $RUN" --settle > /dev/null
press 'id="editor-save"'
press 'id="home-edit"'
visible 'label="e2e renamed '"$RUN"'"'
absent 'label="e2e list '"$RUN"'"'
shot 2-renamed

step "Delete it"
delete_list "e2e renamed $RUN"
shot 3-deleted
printf '\nPASS: %s\n' "$FLOW"
