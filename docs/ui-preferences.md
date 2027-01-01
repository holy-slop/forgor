# UI preferences (the owner's)

The owner tests every round on the phone. Keep these unless the owner changes them.

They describe iOS. Android follows them with Material's components; see [On Android](#on-android) for what differs.

## Lists and rows

- **+ bubble** bottom right in the list colour; it adds an empty row in edit mode. No "New Reminder" row.
- **List colour** (the calendar colour, else `#007AFF`) on the heading, the + bubble and the filled completion circles.
- **Heading** = the list title, large, left-aligned, as the list's first row, in view when the list opens; once it scrolls under the bar the title appears inline in the bar.
- **No horizontal lines anywhere**, including the plain list's top section line (see [Techniques that work](expo-ui.md#techniques-that-work)).
- **Tighter rows:** `listRowInsets` 10 pt top and bottom, 16 pt sides.
- **No sections** in task lists. Row-count changes animate (ease-out, 0.2 s).
- **No autocapitalisation** in titles.
- **The empty completion circle** is systemGray2, nudged 2 pt down to centre on the title's first line.
- **Completing a task:** the row stays 1.5 s, then hides unless Show Completed is on.
- **Swipe left:** Delete (full swipe). No Flag. **Swipe right:** Indent and Outdent, no full swipe. Indent goes under the nearest *visible* sibling (`indentTargets`). Dragging can change the level too; the swipe is quicker for one step.
- **Pull to refresh** saves pending writes, then refetches.

## Keyboard

- Like Reminders, without jitter or dips: Return on a non-empty row opens a new row below; Return on an empty row ends editing; Backspace on an empty row removes it and puts the caret at the end of the row above; leaving a list ends editing (the draft is saved, or discarded if blank). A list never reopens in edit mode.
- Several lines pasted into a title become one reminder or card each, like in Reminders, and the keyboard stays for the last one.
- A list or board that is deleted elsewhere while it is open says so in one short line; no alert, and nothing left to tap but Back and Copy for a title that was being typed.
- Return never draws a newline (handled on the UI thread, see [Techniques that work](expo-ui.md#techniques-that-work)). The retiring field stays mounted until the new one has focus, and the caret is at the end before focus.
- **Add Subtask and Add Tag** take several entries in a row: Return adds the text and keeps the keyboard, and the text stays in the field until its row or pill shows. Return in an empty Add Subtask does nothing; in an empty Add Tag it closes the keyboard.

## Menus and settings

- **One ••• menu per screen**, no separate Edit or + buttons. Home's holds, each with an icon, New List/Group/Board/Smart List, **Resolve Issues (N)** while any exist, **Sign In Again…** while the server refuses the sign-in, Edit, **Nextcloud…** (the account sheet: Sign In, Use Demo Server, Sign Out or Disconnect) and, while the demo server is connected, the **Demo** submenu; while editing, Done takes its place. A list's ••• holds List Settings (and the rest); a board's holds only **Board Settings** and **Refresh**.
- **Settings sheets**, not editors scattered over menus: one per list, board or group (name, colour, icon), opened from the **gear** in Home's Edit mode. The gear is its own element beside the row, not inside the row's button. List Settings is also in the list's ••• and ends with Delete List. List and Board Settings show a **Location** row (On This iPhone or the account) only while an account is connected; it applies at once, and moving to this iPhone asks first. New List and New Board show it too, with the account preselected; there it applies on Done and asks nothing. Board Settings holds rename and recolour, columns (rename, delete, reorder, add), tags, and Archive/Delete Board. Columns and tags apply at once; name and colour apply on Done.

## Sync Issues

- One sheet (Later · Sync Issues · Done) of menu rows, no sub-pages and no group headers: the rows keep their grouping (conflicts, changes the server refused, items deleted in the cloud, read-only ones, then the iPhone's storage issues) without titles. Destructive options in red.
- It opens by itself only for an issue not seen before while nothing is being edited, and never for a failed save (that only counts in Resolve Issues (N)).

## Home and tags

- Section headings "My Lists", "My Boards" and "My Tags" (title2 bold, primary colour); list icons 25 pt, rows grow with the icon. The UI says "board" everywhere, never "deck".
- **Date and Time rows** (tasks and cards): the value as a blue subtitle; tapping the row collapses or expands the calendar or wheel; the quick pills (Today, Tomorrow, This Weekend, Next Week) show only while the calendar is open, in one row that scrolls sideways rather than wrapping.
- **Repeat and End Repeat rows** have icons like the Date and Time rows (`repeat`, `calendar.badge.checkmark`); their labels are primary (white in dark mode), never tinted blue.
- **Tag combobox:** focused and empty it lists up to 5 recently used tags (a per-account list of 10 in local metadata, falling back to the most used); typing filters all tags case-insensitively; Return on a new name creates it (for a Deck label it opens the New Tag page with the name filled in, since a label needs a colour). Done takes a name that is left without Return just the same, also in Add Subtask.
- **Tag pills in rows** are never broken: one that doesn't fit goes to the next line as a whole, with 4 pt between pills and lines; one wider than the row ends with an ellipsis.
- **"Tags", never "Labels"**, in the UI, for task tags and Deck labels alike. The tag field is a combobox with recently used tags. A tag opens a view across lists and boards. Rename and delete a tag everywhere from its gear in Home's Edit mode.

## Deck

- **Cards open in a details sheet** over the board (Cancel/Done, like Reminders). No card screen and no full-screen description editor. The description shows as read-only rich text, and as raw Markdown until that has loaded. A tap edits the raw Markdown; a tap elsewhere in the sheet renders the edit. Nothing is written until Done.
- **Card rows behave like task rows:** tap the title to edit in place; the (i) shows only on the row being edited, with no Done button beside it; swipe for Archive and Delete (List view). No ••• on rows: Archive and Delete also sit in the card sheet under the Column row, with icons.
- **Leading control:** in List view a completion circle. On a board with a done column, checked means "in the done column": checking moves the card there, unchecking moves it to the column before. In Columns view a (->) to the next column, or a circle when the next column is the done column.
- **Card previews** are plain text, at most two lines, in both views; the full description is in the sheet.
- **Card sheet details:** comments are not part of the draft (Send posts at once); Archive and Delete act at once after their alert and close the sheet without applying the draft; Done applies changed fields first, then the column move. The sheet's own completion circle (in the title row) shows only on boards without a done column.
- **Board screen:** List view by default; in Columns one column always fills the screen, and a swipe ends on a whole one. Each page has its own title; the icon-only Jump control stays at the top right, and page dots at the bottom are hidden while editing; board search works like list search. No column counts and no "add column" page.

## On Android

How the app is now; the owner hasn't confirmed each point.

- **Material's look.** Colours, type, menus, dialogs, date picker and clock are Material's, and list, board and tag colours are the user's. Icons are the Material Symbols that fit the SF Symbols (`src/ui/symbols.android.ts`).
- **"Device", not "iPhone"**: On This Device, Move to This Device.
- **Home** marks only groups with a chevron.
- **A screen** has an arrow at the top left, and comes in from the right over Home. Back closes what opened last.
- **Dates:** the calendar and the clock open below their rows like on iOS. The clock is a dial, not a wheel, in the phone's 12 or 24-hour format.
- **Dragging** starts with a long press on a row and goes wherever it goes on iOS, with the same line: to another level, another column, and in Columns another page. The phone ticks when a row lifts and whenever its landing place changes. TalkBack has Move Up and Move Down, Indent and Outdent, and Move to….
- **Columns** shows the title of the column and the Jump control once, above the pages, which have no titles of their own.
- **Swipe actions, one-field typing, Return and Backspace** behave like iOS, and the keyboard never dips between rows.
