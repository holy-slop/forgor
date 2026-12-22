#!/usr/bin/env bash
# Deck: open the demo board, List/Columns, swipe to another column (Jump is icon-only), add a card, card details sheet:
# label and description (edited in place as Markdown), Done, back.
source "$(dirname "$0")/../lib.sh"
ensure_home
step "Open the board"
open_row "Launch Plan" 'id="view-switch"'
press 'label="List"' # the board remembers its view and column between runs
visible 'id="open-card-101"'
shot 1-list

step "Columns view and swipe to the next column"
press 'label="Columns"'
# Jump is an icon-only menu beside the column title: tap its centre. A trailing-edge tap would land
# left of the 30 pt icon (and could dismiss a menu that opened late), so retry the centre once instead.
jump_to() {
  ad press 'id="jump-menu"' > /dev/null 2>&1 || true
  hide_keyboard
  if ! ad wait "id=\"jump-$1\"" 3000 > /dev/null 2>&1; then
    sleep 1
    ad wait "id=\"jump-$1\"" 500 > /dev/null 2>&1 || { press 'id="jump-menu"'; hide_keyboard; }
  fi
  press "id=\"jump-$1\""
}
jump_to 21 # start on the first column whatever the remembered one
visible 'id="open-card-101"'
ad swipe 340 500 50 500 --settle > /dev/null || true
if ! ad wait 'id="open-card-105"' 4000 > /dev/null 2>&1; then
  echo "swipe did not page; using the Jump menu"
  jump_to 22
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

step "Card details sheet: label"
press 'label="e2e card '"$RUN"'"'
visible 'id="card-title"'
press 'id="card-labels-field"'
ad type "To review"
ad keyboard enter # Return on an existing label's name applies it
visible 'id="card-labels-remove-To review"'
hide_keyboard
shot 3-card-label

step "Card details sheet: description (Markdown field)"
# A new card has no description: the placeholder field is the Markdown field itself.
press 'id="markdown-description"'
ad type "e2e **note**"
hide_keyboard # leaving the field shows the draft as rich text
absent 'id="markdown-description"'
visible 'id="card-description-edit"'
shot 4-card-description

step "Done saves the card and closes the sheet"
press 'id="card-done"'
absent 'id="card-title"'
# The row's spoken label lists the title, its labels and the description preview.
visible 'label="e2e card '"$RUN"', To review, e2e note"'

step "Back"
back
visible 'id="home-menu"'
printf '\nPASS: %s\n' "$FLOW"
