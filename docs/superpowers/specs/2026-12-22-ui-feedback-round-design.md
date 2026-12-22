# UI feedback round (Dec 2026): design

## Intent

The owner tested v1 on the phone in demo mode and on their own account. Forgor should feel like
Apple Reminders. Deck boards are **Reminders lists with extras**, not a second app. This round:
- removes chrome the owner doesn't want;
- fixes the jank on Home;
- makes Deck screens reuse the list screens' parts.

All of this stays within the existing rules: Expo Go only, `@expo/ui` SwiftUI, and the purity, TDD
and secrets rules in AGENTS.md.

## Goals

The items are grouped by screen. The owner's words are paraphrased; **(call)** marks a decision
the designer made that the owner can still correct.

### Home

1. **One ••• menu instead of Edit and +.** The trailing toolbar item becomes a `Menu`
   (`ellipsis`). It holds New List, New Group, New Board, New Smart List and, after a divider,
   **Edit**. There is no leading Edit button. While editing, a **Done** button ends edit mode
   (call: trailing, in place of •••).
2. **Fix the duplicated toolbar items.** The screenshot shows "Edit Edit" and "+ +". The cause is
   not yet known: find it before changing anything (systematic debugging). Nothing from Home
   should appear twice.
3. **Edit mode rows.** No count, and a **gear** (`gearshape`) instead of `info.circle`. The gear
   opens that item's Settings (see Settings below). Swipe-to-delete and drag-to-reorder stay.
4. **Reordering must be instant.** Today `move()` runs through `run()`, which:
   - sets `busy`, so a `LoadingState` row is inserted at the top of the `List` and the layout
     jumps;
   - sets `blocked`, so every row is disabled and dimmed;
   - keeps the old order until the server writes and the reload finish, so the row snaps back,
     then jumps.

   Required:
   - show the new order immediately (optimistic local order) and save in the background;
   - don't dim the rows while saving;
   - if the save fails, roll back to the server order and show the existing error banner.
   - Writes must still be serialized.
   - **(call)** Today `HomeQueue.run` (`src/features/home/operations.ts`) drops a non-full job
     while another is running. That only works because `blocked` disables everything. Change it
     to **chain** jobs, so a second drag, or New List during a background flush, waits its turn
     instead of being dropped.
   - Each drag computes its change from the current optimistic order, not from the last server
     `home.rows`.
   - `blocked` then covers only the states that really forbid writes: not ready, a
     cross-list move in progress, or a pending list removal. It must not cover the busy state of
     a background save or refresh.
5. **No layout shift from background work.** Launch, returning to Home and pull-to-refresh must
   not insert or remove rows above the content. The spinner card at the top in the owner's
   screenshot is the `busy` `LoadingState` row. Show progress without moving content:
   - the system refresh control during a pull;
   - nothing for the silent refresh on return;
   - on a cold launch with no data yet, a full-screen loading state is fine.

   Also verify that "My Decks" is no longer clipped on first layout.
6. **Smart-list tiles** (Today, Scheduled, All, Completed): the 2×2 grid's outer edges line up
   with the "My Lists" section's edges. Today they are inset further.
7. **"My Tags" section on Home**, replacing today's horizontal "Tags" strip of `#tag  count`
   buttons.
   - **Heading:** "My Tags", the same style as "My Lists" / "My Decks".
   - **Rows:** one tag per line, the same row layout as a list row.
     - A round badge in the tag's colour (item 13), with a `tag.fill` glyph.
     - The tag name.
     - A chevron.
     - **No count.**
   - **Which tags:** the union of the CalDAV task tags (`tagIndex`) and the Deck label titles of
     every board.
     - Matched case-insensitively.
     - Each name is listed once, under the first spelling seen (call: deck spelling first).
   - **Tapping a row** opens the existing `tag:` smart view.
     - **(call)** That view also shows Deck cards carrying a label with that name, as the due
       smart views already mix cards in.
   - **Edit mode:** the row shows a gear instead of the chevron. The gear opens a **Tag Settings**
     popup (a bottom sheet, like the list and board Settings) with **Rename** and **Delete Tag**.
     The owner chose that both act **everywhere**:
     - **Rename** rewrites the tag on every CalDAV task that has it, matched case-insensitively,
       and renames the matching label on every board.
       - **(call)** If the new name already exists, the two merge. Tasks keep a single copy, and
         on a board that already has a label with the new name, cards move to that label and the
         old label is deleted.
     - **Delete** removes the tag from every task and deletes the matching label from every
       board, which removes it from its cards.
     - **Confirmation:** an alert before either action names the scope, for example "Rename
       ‘home’ on 12 reminders and 2 boards?".
     - **Writes:** bulk changes go through the existing write paths: the account store's task
       writes, which keep unknown properties and leave `PRIORITY` untouched, and the Deck client.
       New data-layer operations are test-first:
       - `renameTag`/`deleteTag` across task lists;
       - the matching label operations across boards.
     - **(call)** **Partial failure:** finish what can be finished, then show the existing error
       banner, naming how many items failed. Pull to refresh retries refused writes, as today.
     - Read-only lists are skipped, and the confirmation says so.
   - The search-results tag chips, if any, use the pills.
   - Confirmed by the owner: the doubled "Edit Edit" / "+ +" also happens in demo mode, so item 2
     can be reproduced with sample data.

### List screen (CalDAV)

8. **Remove sections entirely from the UI:**
   - section grouping and headers in the list;
   - "Add Section" in the ••• menu;
   - `SectionPicker` in details;
   - "Loading sections…" and the retry row;
   - `local.assign` on add.

   Tasks are shown in normal order whatever section they were in. **(call)** Stored section
   metadata is left in place but no longer read. Remove section code from `src/data/local` only
   where nothing else uses it, test-first.
9. **No bottom status line:** remove the task count and sync status (`status={syncStatus(snap)}`
   in `TaskListToolbar`). Errors still show as the existing banners.
10. **••• menu:**
    - "Show List Info" becomes **List Settings**, with a `gearshape` icon, and opens Settings;
    - "Add Section" goes;
    - the other items stay.
11. **Search this list.** A `magnifyingglass` toolbar button sits just left of •••. It opens a
    search field at the **bottom of the screen, above the keyboard**, that filters this list's
    rows by title and notes (call: the same matching as Home search, scoped to one list).
    - Cancelling or clearing restores the list.
    - Home search is unchanged.
    - Check the v58 `searchable` docs for bottom or toolbar placement first. If it can't be done
      that way, use a bottom-anchored `TextField` overlay above the keyboard.
12. **Collapsed subtask count counts every level.** If a has child b, b has children c and d, and
    d has child e, a collapsed **a** shows **4 subtasks**. Today it shows 1. Keep today's rule for
    which tasks count (open vs all) and only extend it to all descendants (`descendantsOf`).
    Model change: test first.
13. **Tags as coloured pills on rows.**
    - Each tag renders as a capsule pill, the same shape as Deck's label `Badge`.
    - **Tag colour rule**, used everywhere a tag appears:
      1. If any board has a label with the same name (case-insensitive), use that label's colour.
         If several boards do, use the **first board in Home's board order** that has it.
      2. Otherwise, a stable hash of the lower-cased name into a fixed palette of iOS system
         colours. The same tag always gets the same colour, on every screen.
    - **Pure helper:** `tagColor(name, boards)`. It needs the boards' labels, which `DeckBoard`
      already carries. Test first.
    - Pills replace the `#tag #tag` text in `rowMetadata`.
    - Pure helper in `src/model/` (or `src/ui/` if it needs no model access): test first.

### Details sheet: shared by tasks and cards

The owner chose: **cards open in a bottom sheet like task details**. The `card:` and
`description` NavigationStack destinations are removed. Board, smart-result and search taps on a
card open the card sheet over the current screen. Update AGENTS.md "Navigation" and the README to
match.

14. **One sheet frame**, built from the current `TaskDetailsSheet` frame:
    - header row: leading **Cancel**, the "Details" title, and a trailing **Done** button that
      saves and closes;
    - the same `Form` and section styles;
    - the same title field style.

    **Both sheets keep edits as a draft until Done.** The owner chose this ("both like
    Reminders").
    - **Cancel discards the draft.** Swiping the sheet down does the same as Cancel, with today's
      task-sheet behaviour (`interactiveDismissDisabled` and the discard confirmation when the
      draft is dirty).
    - **Cards change behaviour:** today every edit writes at once. The card sheet now holds a
      draft of the title, description, due date and time, labels, column and done state. On Done
      it applies only the fields that changed, through the existing `DeckBoardController` methods
      (`updateCard`, `saveDescription`, label assign and unassign, `moveCardToStackEnd`,
      `setDone`).
      - **Order:** fields first, then the column move.
      - **Byte-for-byte rule:** a field the user didn't change is never written.
      - **Description:** the existing failed-save draft recovery stays.
    - **(call)** **Comments are not part of the draft.** Send posts the comment at once, as today,
      because a comment is its own server object and Cancel undoing a sent comment would surprise
      the user.
    - **(call)** **Archive and Delete act at once** after their confirmation alert, and close the
      sheet without applying the draft.
    - **Card draft helper:** compute changed fields and an ordered list of writes. It is pure and
      lives in `src/data/deck/`, test first.

    Factor it into shared components (for example `src/ui/details/`). `TaskDetailsSheet` and a new
    `CardDetailsSheet` then compose it.
15. **Order of sections:**

    | Tasks | Cards |
    |---|---|
    | Title, Notes, URL | Title, **Description** (see 16) |
    | Date and Time (17) | Date and Time (17) |
    | Repeat | none |
    | Tags (18) | Labels (18) |
    | Subtasks | none |
    | none | **Comments** (19) |
    | **List** (20) | **Column** (20) |
    | none | Archive Card / Delete Card buttons (call: a final section of destructive buttons, replacing the card ••• menu; confirm with the existing alerts) |

    The list and column row moves **to the bottom**, below subtasks and comments.
16. **Card description: approach C (the owner chose it for simplicity).**
    - **Not focused:** the description renders read-only as rich text, using the existing
      `DescriptionEditor` with `editable={false}` and `layout="inline"`. Links open natively.
    - **Empty description:** a placeholder "Description" field.
    - **Tap the description to edit:** it becomes the native `MarkdownDescriptionField`, a
      multi-line `TextField` showing raw Markdown, with the keyboard up. The owner can "just start
      typing" as with Reminders notes.
    - **Saving:** leaving the field, or closing the sheet, saves through
      `controller.saveDescription` with `plain: true`. Keep the existing "write only if changed"
      rule (`decideSave`/`isDirty`), and the draft and failed-save recovery (Resume/Discard
      Draft).
    - **Remove:** the "Edit", "Add Description" and "Edit as Markdown" buttons, the full-screen
      `Editing` destination and `useDescriptionNavigation`.
    - **Editable TipTap:** it is no longer reachable. Delete what becomes dead code, but keep the
      read-only renderer and its `chooseEditorMode`-independent paths.
17. **Date and Time rows. The owner chose "inline + aligned pills".** Used by tasks and cards.
    - **Date row:** icon, "Date", and when on, the chosen date as a blue subtitle (for example
      "Monday, 1 March 2027", in the device locale), like Reminders.
    - **Turning Date on** shows the calendar.
    - **Tapping the row** while on collapses or expands the graphical calendar.
    - **Quick pills** (Today, Tomorrow, This Weekend, Next Week) sit in **one row**, left-aligned
      with the row's text inset, the same height.
      - If they don't fit (large Dynamic Type or a narrow width), the row scrolls horizontally
        instead of wrapping unevenly.
      - The selected pill is filled.
    - **Time row:** same pattern. A subtitle shows the time; tapping expands or collapses the
      wheel.
    - **Cards:** Deck due dates always have a time (`changeDue`). Cards use the same component
      through a small adapter. Today the card uses `datePickerStyle('compact')`; that goes away.
18. **Tags (tasks) and Labels (cards) are edited the same way, with a combobox.** The owner asked
    for this.
    - **In the sheet:** the Tags / Labels section shows the applied pills (tap a pill to remove
      it, as today), then an "Add Tag" / "Add Label" combobox field.
    - **Focused and empty:** the field shows a short dropdown list of **recently used** tags,
      preloaded and not already applied (call: up to 5).
    - **Typing** filters all known tags (case-insensitive substring). The list is ordered:
      recently used first, then by use count.
    - **Choosing a row**, or Return on an exact match, applies that tag. Return on a new name
      creates it.
    - **Dropdown appearance:** plain rows with the tag pill, directly below the field inside the
      same section. It is not a horizontal strip, and it is not a separate sheet.
    - **"Recently used"** is a small per-account list in local metadata (`src/data/local`, test
      first). It records the last N tags applied in the app; call: N = 10, most recent first.
      Until it has entries, fall back to the most-used tags (`tagIndex` counts).
    - **Remove** today's `TagEditor` "Suggestions" strip entirely.
    - Pills use item 13's colours. Labels keep their server colours.
    - **(call)** For labels, the combobox lists the board's labels, and recency is tracked the
      same way.
    - **(call)** Return on a new name creates a tag at once. For a label it opens today's "New
      Label…" page with the name filled in, because a Deck label needs a colour. So the shared
      combobox takes a "create new" hook.
    - **The multi-select panel** in `ListPanel`, which also uses `TagEditor`, switches to the same
      picker.
19. **Comments.** The add-comment field and its Send button move **inside** the Comments section,
    as its last row, for every Dynamic Type size. Today it is a separate bar under the list for
    regular sizes.
20. **List / Column row, styled like Reminders.**
    - A coloured round badge icon: the list's colour and icon for tasks; the board colour and
      `rectangle.stack` for cards.
    - The label "List" / "Column", the current value in secondary text, and a chevron.
    - Tapping it opens the choices **(call: a `Menu`, as today, since there is no navigation
      inside the sheet)**.
    - Moving a task to another list and moving a card to another column keep today's behaviour.
21. **Card "Done" control.**
    - No `Toggle` in the body.
    - A completion circle sits **in the title row**, leading, the same as the list row's circle
      (the header is taken by Cancel and Done, item 14). It is labelled "Mark as Done" / "Mark as
      Not Done" and changes the draft.
    - It is shown **only when the board has no stack with `isDoneColumn`**. On such boards,
      moving to the done column is how a card is completed.
    - The row's completion circle and swipe action follow the same rule (call).

### Deck board

22. **List view = the task list screen's layout.**
    - **Same parts:** heading (`ListHeading`), add bubble, row metrics, swipe chrome, empty states
      and toolbar (search button, then •••).
    - **Card rows** use the task row's structure: completion circle, title, metadata line. The
      metadata line holds the due date, label pills, the comment icon with its count, and the
      description preview.
    - Tapping the row opens the card sheet.
    - **(call)** The per-row ••• menu in **Columns view** (`card-menu-<id>`: Move, Mark Done,
      Archive, Delete) **stays**. Columns rows can't have swipe actions without fighting the
      `TabView` paging gesture. List view keeps its swipe actions. The Mark Done entries follow
      item 21's rule.
    - Before building, the builder lists the remaining visual differences between `TaskRow` and
      `CardRow` and resolves each toward `TaskRow`, unless it's Deck-only data.
23. **Columns view keeps the paging `TabView`, with these changes:**
    - remove the trailing **"add column" page** and the "Add Column" item in Jump;
    - **page dots** go to the **bottom centre** of the screen as an overlay, clear of the add
      bubble at the bottom right;
    - **Jump:** only the `rectangle.stack` icon, no text, tinted in the board accent like the other
      toolbar icons;
    - **column header:** no card count;
    - **column ••• menu** (rename and delete column): removed; it moves to Settings
      (call: from both views).
    - With **no columns**, show the existing "Add Column" empty state; its button opens Board
      Settings.
24. **Comment icon** (`bubble.left`) in rows: the size of the secondary metadata text (footnote),
    not body. Today it is larger than its count.
25. **Board search:** the same search button and bottom field as item 11, filtering card titles
    and descriptions in both views.

### Settings: lists and boards

26. **One Settings sheet per list or board**, opened from the gear in Home edit mode and from
    "List Settings" / "Board Settings" in the screen's ••• menu.
    - **Shared top:** name, colour, and (lists only) icon. This is today's `HomeEditor` content.
    - **Boards add:**
      - **Columns:** each column, with rename and delete; an "Add Column" row; drag to reorder.
      - **Labels:** today's Labels panel.
      - **Archive Board** and **Delete Board.**
    - **Lists add:** Delete List.
    - **Groups** keep their editor (name and member lists), opened from the same gear.
    - **Remove the board ••• menu items** that moved here. The board ••• menu then holds Board
      Settings and Refresh.
    - **(call)** Settings is a `BottomSheet` with inner navigation done by swapping panels, like
      `BoardSheet` today. It is not a NavigationStack destination.

## Non-goals

- Formatting menus, live rich-text editing or TipTap editing of descriptions (approaches A and B
  were declined).
- Changes to sync, server writes, the VTODO codec or the Deck API, beyond what each item needs.
- New native code or development builds.
- Priority or flags (product rule).

## Anti-goals: this round fails even if it works when

- any Home action makes content jump, dim or flicker;
- Deck and list screens still look like two different apps side by side;
- an unchanged description or task is written back to the server (byte-for-byte rule);
- testIDs used by `e2e/demo-smoke.sh` disappear without updating the script.

## Constraints

- **Expo Go, SDK 58, `@expo/ui` SwiftUI.** Read the v58 docs before any API change. The quirks in
  `docs/spikes/PLANNER_HANDOFF.md` §5 apply: a `ContextMenu` on a row disables `onMove`; Button
  `systemImage` needs a label; `listRowInsets` zeroes unset edges.
- **The owner's preferences in §4:**
  - no horizontal lines;
  - 10 pt row insets;
  - no autocapitalisation;
  - the + bubble in the list colour;
  - the keyboard flow.
- **`src/model/` and `src/data/` stay pure.** Changes to them are TDD.
- **Testing:** use demo data only. Run `npx jest`, `npx tsc --noEmit` and `npx expo lint` before
  reporting done.
- **(call) On-device checks.**
  - The owner checks each stage on their phone through the dev server ("Try with sample data").
  - Platform-risky items are built early in their stage, so the owner sees them first: the bottom
    search field (11), the read-only description WebView inside a sheet (16), a picker sheet opened
    from inside the details sheet (18) and pill fit (17).
  - Use **at most one** Expo Simulators session, at the end, for the e2e run.
  - The e2e flows (`e2e/`), not just `demo-smoke.sh`, use testIDs this round removes or renames,
    such as `home-edit`, `edit-markdown`, `save-description`, `jump-menu` and the `card:` route.
    Update them in the same stage as the UI change.

## Approaches considered

**Card description.** The owner chose C, for simplicity:
- **A.** Editable TipTap in place, with a floating formatting bar on selection or long-press.
  Medium to large.
- **B.** A with a keyboard toolbar instead. Medium.
- **C.** Native Markdown field while editing, rich read-only view otherwise. Small.

A and B shared a risk: keeping the caret visible in a sheet that contains a growing WebView.

**Card presentation.** The owner chose **a sheet for both** tasks and cards, over a full screen
for both.

**Sheet saving.** The owner chose **draft + Cancel/Done for both**. The alternatives were keeping
cards save-as-you-go, or making both save-as-you-go.

**Tag edits.** The owner chose for rename and delete to apply **everywhere**, tasks and Deck
labels. The alternatives were tasks only, or everywhere plus a colour picker.

**Deck and list parity.** The designer chose shared components over restyling Deck to match: two
separate implementations would drift apart again.

## Left to the builder

- Root cause of the duplicated Home toolbar items (item 2).
- Exact pill palette and hash (item 13). It must be readable in light and dark mode.
- How the list search field is anchored (item 11), within the stated behaviour.
- File layout of the shared details and settings components.
- Order of work. Suggested: Home jank and toolbar → list screen items → shared details sheet →
  card sheet → board screen → Settings.
