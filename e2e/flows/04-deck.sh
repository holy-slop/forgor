#!/usr/bin/env bash
# Deck: open the demo board, List/Columns, swipe to another column, add a card, card details:
# label and description (edited in place as Markdown), back.
source "$(dirname "$0")/../lib.sh"
ensure_home
step "Open the board"
open_row "Launch Plan" 'id="view-switch"'
press 'label="List"' # the board remembers its view and column between runs
visible 'id="open-card-101"'
shot 1-list

step "Columns view and swipe to the next column"
press 'label="Columns"'
tap_trailing 'id="jump-menu"'; hide_keyboard; press 'id="jump-21"' # start on the first column whatever the remembered one
visible 'id="open-card-101"'
ad swipe 340 500 50 500 --settle > /dev/null || true
if ! ad wait 'id="open-card-105"' 4000 > /dev/null 2>&1; then
  echo "swipe did not page; using the Jump menu"
  tap_trailing 'id="jump-menu"'; hide_keyboard; press 'id="jump-22"'
fi
visible 'id="open-card-105"'
shot 2-second-column
# Stay in Columns: the + bubble adds to the shown column, and its short list keeps the new row on screen.

step "Add a card with + and the keyboard"
press 'id="add-card"'
type_title "e2e card $RUN"
ad keyboard enter
ad keyboard enter
visible 'label="e2e card '"$RUN"'"'

step "Card details: label"
press 'label="e2e card '"$RUN"'"'
visible 'id="card-title"'
press 'id="pick-labels"'
press 'id="toggle-label-12"'
visible 'label="To review, selected"'
press 'id="close-label-picker"'
visible 'label="To review label options"'
shot 3-card-label

step "Card details: description (Markdown field)"
# A new card has no description: the placeholder field is the Markdown field itself.
press 'id="markdown-description"'
ad type "e2e **note**"
hide_keyboard # leaving the field saves it and shows it as rich text
absent 'id="markdown-description"'
visible 'id="card-description-edit"'
shot 4-card-description

step "Back"
back
visible 'id="view-switch"'
back
visible 'id="home-menu"'
printf '\nPASS: %s\n' "$FLOW"
