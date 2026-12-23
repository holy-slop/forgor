#!/usr/bin/env bash
# Deck: open the demo board, List/Columns, swipe to another column (Jump is icon-only), add a card, edit its title
# in place, card details sheet via the row's (i): label and description (edited in place as Markdown), Done,
# archive a second card from its details sheet, delete the card with a List-view swipe, Board Settings, back.
source "$(dirname "$0")/../lib.sh"
ensure_home
step "Open the board"
open_row "Launch Plan" 'id="view-switch"'
press 'label="List"' # the board remembers its view and column between runs
visible 'id="card-title-101"'
# The demo board has no done column: List-view rows lead with Deck's done-flag circle.
visible 'id="check-card-101"'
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
visible 'id="card-title-101"'
ad swipe 340 500 50 500 --settle > /dev/null || true
if ! ad wait 'id="card-title-105"' 4000 > /dev/null 2>&1; then
  echo "swipe did not page; using the Jump menu"
  jump_to 22
fi
visible 'id="card-title-105"'
# Columns rows look like reminders, but lead with (->) to the next column (the next one is not a
# done column); there is no row ••• menu (its commands live in the card sheet).
visible 'id="card-next-105"'
shot 2-second-column
# Stay in Columns: the + bubble adds to the shown column, and its short list keeps the new row on screen.

step "Add a card with + and the keyboard"
press 'id="add-card"'
type_title "e2e card $RUN"
ad keyboard enter
ad keyboard enter
visible 'label="e2e card '"$RUN"'"'

step "Edit the card title in place"
# A tap on the title edits it like a reminder's (caret at the end); Return saves and opens a new row
# below, Return on that empty row ends editing.
press 'role=button label="e2e card '"$RUN"'"'
type_title " x"
ad keyboard enter
ad keyboard enter
visible 'label="e2e card '"$RUN"' x"'
# There is no Done button beside the (i): hiding the keyboard (a tap elsewhere, a scroll) ends
# editing and saves, as on a task list.
press 'role=button label="e2e card '"$RUN"' x"'
type_title "y"
hide_keyboard
visible 'label="e2e card '"$RUN"' xy"'

step "Card details sheet via the row's (i): label"
open_card "e2e card $RUN xy"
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
visible 'label="e2e card '"$RUN"' xy, To review, e2e note"'

step "Archive a card from its details sheet"
# Columns view has no swipe (a horizontal swipe pages) and no row menu: Archive and Delete sit in the
# card sheet, below its Column row. Archive asks first, then closes the sheet without saving the draft.
press 'id="add-card"'
type_title "e2e archive $RUN"
ad keyboard enter
ad keyboard enter
visible 'label="e2e archive '"$RUN"'"'
open_card "e2e archive $RUN"
visible 'id="card-title"'
reveal 'id="archive-card"'
shot 5-card-sheet-actions
press 'id="archive-card"'
alert_confirm "Archive card?"
absent 'id="card-title"'
absent 'label="e2e archive '"$RUN"'"'

step "Delete the card with a List-view swipe"
press 'label="List"'
reveal 'label="e2e card '"$RUN"' xy, To review, e2e note"'
swipe_left 'label="e2e card '"$RUN"' xy, To review, e2e note"'
ad wait 'role=group label="Delete card?"' 1500 > /dev/null 2>&1 || press 'label="Delete e2e card '"$RUN"' xy" || label="Delete"'
alert_confirm "Delete card?"
absent 'label="e2e card '"$RUN"' xy, To review, e2e note"'
shot 6-card-deleted

step "Board Settings: columns, tags, archive and delete on one page"
# Board Settings is a button in the ••• menu (no submenu); Cancel closes it without a change.
menu_item 'id="board-menu"' 'id="board-settings"'
visible 'id="settings-name"'
visible 'id="settings-add-column"'
shot 7-board-settings
press 'id="settings-cancel"'
absent 'id="settings-name"'

step "Back"
back
visible 'id="home-menu"'
printf '\nPASS: %s\n' "$FLOW"
