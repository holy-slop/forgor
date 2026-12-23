#!/usr/bin/env bash
# Create a list, open List Settings from its ••• menu, rename it (Edit mode), delete it from its List Settings.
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

step "Delete it from its own List Settings"
# Delete List sits at the bottom of List Settings inside the list too (spec 26); after the alert the
# sheet closes and the list screen pops back to Home. Flows 01 and 03 delete from the Home gear.
open_row "e2e renamed $RUN" 'id="add-task"'
menu_item 'id="more-menu"' 'id="list-settings"'
ad scroll down 0.6 --until 'id="settings-delete"' --max-passes 5 > /dev/null || fail "no Delete List in List Settings"
for _ in 1 2 3; do
  tap_leading 'id="settings-delete"' || true
  ad wait 'role=group label="Delete List?"' 3000 > /dev/null 2>&1 && break
done
alert_confirm "Delete List?"
visible 'id="home-menu"'
absent 'label="e2e renamed '"$RUN"'"'
shot 3-deleted
printf '\nPASS: %s\n' "$FLOW"
