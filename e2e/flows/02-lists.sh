#!/usr/bin/env bash
# Create, rename and delete a list.
source "$(dirname "$0")/../lib.sh"
ensure_home
step "Create a list"
menu_item 'id="home-add" || label="Add"' 'id="new-list" || label="New List"'
visible 'id="editor-name"'
press 'id="editor-name"'
ad type "e2e list"
press 'id="editor-save"'
visible 'label="e2e list"'
shot 1-created

step "Rename it (Edit mode)"
press 'id="home-edit"'
press 'label="Edit e2e list"'
visible 'id="editor-name"'
ad fill 'id="editor-name"' "e2e renamed" --settle > /dev/null
press 'id="editor-save"'
press 'id="home-edit"'
visible 'label="e2e renamed"'
absent 'label="e2e list"'
shot 2-renamed

step "Delete it"
press 'id="home-edit"'
press 'label="Edit e2e renamed"'
press 'id="editor-delete"'
press 'id="confirm-delete"'
press 'id="home-edit"'
absent 'label="e2e renamed"'
shot 3-deleted
printf '\nPASS: %s\n' "$FLOW"
