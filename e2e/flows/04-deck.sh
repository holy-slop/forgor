#!/usr/bin/env bash
# Deck: open the demo board, List/Columns, swipe to another column, add a card, card details:
# label and description (Markdown fallback field), back.
source "$(dirname "$0")/../lib.sh"
ensure_home
step "Open the board"
press 'id="deck-1"'
visible 'id="view-switch"'
visible 'id="open-card-101"'
shot 1-list

step "Columns view and swipe to the next column"
press 'label="Columns"'
visible 'id="open-card-101"'
ad swipe 340 500 50 500 --settle > /dev/null || true
if ! ad wait 'id="open-card-105"' 4000 > /dev/null 2>&1; then
  echo "swipe did not page; using the Jump menu"
  menu_item 'id="jump-menu"' 'id="jump-22"'
fi
visible 'id="open-card-105"'
shot 2-second-column
press 'label="List"'

step "Add a card with + and the keyboard"
press 'id="add-card"'
type_title "e2e card"
ad keyboard enter
ad keyboard enter
visible 'label="e2e card"'

step "Card details: label"
press 'label="e2e card"'
visible 'id="card-title"'
press 'id="pick-labels"'
press 'id="toggle-label-12"'
visible 'label="To review, selected"'
press 'id="close-label-picker"'
visible 'label="To review label options"'
shot 3-card-label

step "Card details: description (Markdown field)"
press 'id="edit-markdown"'
visible 'id="markdown-description"'
press 'id="markdown-description"'
ad type "e2e **note**"
press 'id="save-description"'
absent 'id="markdown-description"'
shot 4-card-description

step "Back"
back
visible 'id="view-switch"'
back
visible 'id="home-add"'
printf '\nPASS: %s\n' "$FLOW"
