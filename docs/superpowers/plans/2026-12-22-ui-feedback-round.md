# UI Feedback Round (Dec 2026) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development
> (recommended) or superpowers:executing-plans to implement this plan task by task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement the owner's December feedback.
- Home: no jank, a ••• menu and My Tags.
- List screen: no sections, list search, tag pills and recursive subtask counts.
- One shared draft-based details sheet for tasks and cards.
- The Deck board reuses the list UI.
- Settings sheets for lists, boards and tags.

**Architecture:**
- Pure helpers come first, test-first:
  - in `src/model/`, `src/data/` and `src/ui/`;
  - in `src/features/**/*.ts` logic files, which follow the same purity rule.
- Thin `@expo/ui` SwiftUI components then compose them.
- Shared UI that tasks and cards both use lives in `src/ui/details/` and `src/ui/components/`.
- Deck-only parts stay in `src/features/deck/`, and they extend the shared parts rather than
  copying them.
- Cards stop being NavigationStack destinations: `card:` and `description` are removed. They
  open in a `BottomSheet`, like task details.

**Tech Stack:**
- Expo SDK 58 in Expo Go;
- `@expo/ui/swift-ui` (iOS 26);
- React 19 with the React Compiler lint rules;
- Jest via `jest-expo`, with `test-renderer` for `.tsx` tests (see
  `src/features/home/__tests__/rows.test.tsx` for the `@expo/ui` mock pattern);
- TipTap read-only renderer (existing).

**Spec:** `docs/superpowers/specs/2026-12-22-ui-feedback-round-design.md`. Item numbers below,
such as "spec 4", refer to it. Read it alongside this plan.

## Global Constraints

- **Expo Go only.** No native modules and no development build. Read
  `https://docs.expo.dev/versions/v58.0.0/sdk/ui/swift-ui/` before using any `@expo/ui` API this
  plan doesn't already name.
- **`src/model/` and `src/data/` import no React, React Native, `@expo/ui` or `expo-*`.** Every
  change there is test-first.
- **Product rules:**
  - no flag and no priority, and `PRIORITY` is left untouched;
  - unknown VTODO properties survive;
  - **an unchanged field is never written** (byte-for-byte rule).
- **Owner UI preferences** (`docs/spikes/PLANNER_HANDOFF.md` §4):
  - no horizontal lines;
  - `rowChrome(10)` insets;
  - no autocapitalisation in titles;
  - the + bubble in the list colour;
  - the Reminders keyboard flow.
- **`@expo/ui` quirks** (§5):
  - `ContextMenu` on a row disables `onMove`;
  - Button `systemImage` needs `label`;
  - `listRowInsets` zeroes the edges you leave out;
  - Text testIDs are invisible to automation.
- **Demo data only for UI testing.** Never sign the app in to the real server. Never put server
  URLs, credentials or personal data in commits, tests or logs.
- **Before every commit:** run `npx jest` (relevant files) and `npx tsc --noEmit`. **Before
  reporting a stage done:** also run `npx jest` (all) and `npx expo lint`.
- **When a task removes or renames a testID used in `e2e/lib.sh` or `e2e/flows/*.sh`,** that task
  updates the script.
- **Stages end with an owner check on the phone** through the running dev server, "Try with
  sample data". Stop after each stage and report.

## Review Focus

1. **Case-only tag rename** ("Home" → "home") must rename. It must not count as a merge and delete
   the tag. Tested in Task 18.
2. **Two quick reorders, or a reorder during the silent refresh on return,** must both be
   applied in order, with no snap-back. Tested in Task 1 (queue) and Task 2 (`applyMove`).
3. **Opening a card and pressing Done without changes,** or Cancel after changing the column,
   labels and done state, must write nothing. Tested in Task 12.
4. **A description re-rendered by the read-only view, then left unedited,** must not be saved,
   even with trailing whitespace or CRLF. Tested in Task 14.
5. **A tag that matches a Deck label only by case or surrounding spaces** ("  Home " vs label
   "home") takes the deck colour, is listed once in My Tags, and the rename finds the label.
   Tested in Tasks 4 and 18.

---

## Stage 1: Home

### Task 1: The Home queue chains jobs instead of dropping them

**Files:**
- Modify: `src/features/home/operations.ts` (`HomeQueue`, lines 74–89)
- Test: `src/features/home/__tests__/operations.test.ts`

**Interfaces:**
- Produces: `HomeQueue.run(work: () => Promise<boolean>, full: boolean): Promise<boolean>`.
  - Same signature as today.
  - Non-full jobs now **wait** for the running job and run in arrival order.
  - A `full` job still coalesces with a pending `full` job.

- [ ] **Step 1: Write failing tests**
  - `queues a second write behind a running one`: start job A, which resolves later, then job B.
    Assert B's work starts only after A resolves, and both promises resolve `true`.
  - `queues a write behind a full refresh`: start a `full` job, then a write. Assert the write
    runs after it and resolves `true`, not `false`.
  - `coalesces concurrent full refreshes`: two `full` calls while one is running return the same
    promise. This is today's behaviour; keep it.
- [ ] **Step 2: Run** `npx jest src/features/home/__tests__/operations.test.ts`. Expected: the first
  two FAIL, with `false` returned.
- [ ] **Step 3: Implement.** Keep a single tail promise. Each job chains on `tail.then(work, work)`.
  A `full` job that arrives while another `full` job is pending returns that pending promise.
- [ ] **Step 4: Run the tests.** Expected: PASS. Run all of `src/features/home` too, and fix any
  test that asserted the old "dropped" behaviour.
- [ ] **Step 5: Commit** with the message "Queue Home writes instead of dropping them (spec 4)".

### Task 2: Optimistic reorder and no layout shift on Home

**Files:**
- Modify: `src/features/home/home.ts` (add `applyMove`)
- Modify: `src/features/home/useHome.ts`
  - `move`;
  - `blocked`;
  - expose `rows` instead of `home.rows` where the UI reads them.
- Modify: `src/features/home/HomeScreen.tsx`
  - remove `{busy || snapshot.moving ? <LoadingState /> : null}` from inside the `List`;
  - stop passing `blocked` into row `disabled`/`inactive` for busy states.
- Test: `src/features/home/__tests__/home.test.ts`

**Interfaces:**
- Produces: `applyMove<R extends { key: string }>(rows: R[], source: number, destination: number): R[]`
  in `home.ts`.
  - It returns the rows in the order SwiftUI shows after the drop: the same gap semantics as
    `moveRows`, so children move with their group.
  - If nothing moved, it returns the input array, the same reference.
- Produces: `useHome(...)` returns these additions:
  - `rows: Row[]`: the optimistic order while a move is in flight, otherwise `home.rows`;
  - `blocked`: true only when `!ready || snapshot.moving || !!pendingUrl`. It no longer includes
    `busy`.

- [ ] **Step 1: Write failing tests** in `home.test.ts`:
  - `applyMove moves a root list below the next root`;
  - `applyMove moves a group together with its children`;
  - `applyMove returns the same array for a no-op drop`.

  Build the fixtures with `buildHome`, as the existing `moveRows` tests do.
- [ ] **Step 2: Run** `npx jest src/features/home/__tests__/home.test.ts`. Expected: FAIL,
  because `applyMove` is undefined.
- [ ] **Step 3: Implement `applyMove`.** Reuse `moveRows`' sibling logic. Extract the shared part
  instead of duplicating it.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Wire it into `useHome.move`:**
  - set `optimistic` state to `applyMove(rows, source, destination)` **before** queueing;
  - compute `moveRows` from the current `rows`, which is optimistic if one is present;
  - clear `optimistic` after the queued job's `reload` finishes;
  - on failure, clear it as well, so the server order returns, and keep `setError`.
- [ ] **Step 6: HomeScreen:**
  - no `LoadingState` row inside the `List`;
  - `refreshable` covers pull-to-refresh;
  - before `ready`, render `LoadingState` **instead of** the `List` (cold launch only);
  - rows use `rows` from `useHome`.
- [ ] **Step 7: Update `rows.test.tsx` / `renewal.test.tsx`** if they assert the spinner row or
  disabled rows while busy. Run `npx jest src/features/home`. Expected: PASS.
- [ ] **Step 8: Commit** with the message "Reorder Home rows immediately and stop the busy row
  shifting the list (spec 4, 5)".

### Task 3: Home toolbar: one ••• menu, fix the duplicates, edit-mode rows, tile width

**Files:**
- Modify: `src/features/home/HomeScreen.tsx`
- Modify: `src/Root.tsx`, only if the root cause of the duplication is there
- Modify: `e2e/lib.sh` and `e2e/flows/02-lists.sh` (`home-edit`, `home-add`)
- Test: `src/features/home/__tests__/rows.test.tsx`

**Interfaces:**
- Produces testIDs:
  - `home-menu`: the ••• `Menu`, with `systemImage="ellipsis"`;
  - `new-list`, `new-group`, `new-board`, `new-smart`: kept;
  - `home-edit-start`: the Edit item inside the menu;
  - `home-edit-done`: the Done button shown while editing;
  - `settings-<rowId>`: the gear button in edit mode.

- [ ] **Step 1: Root-cause the doubled "Edit Edit" / "+ +"** (superpowers:systematic-debugging).
  - It reproduces in demo mode.
  - Hypotheses to check in order:
    1. `ToolbarItem`s rendered by both `HomeScreen` and a parent;
    2. `Toolbar.Content` mounted twice through `BottomSheet`'s `anchor`;
    3. the `NavigationStack` root re-rendering inside the `ZStack`.
  - Write down the finding in the commit message. Don't change code before the cause is known.
- [ ] **Step 2: Write failing tests** in `rows.test.tsx`:
  - `Home toolbar has one menu with every create action and Edit`: exactly one `home-menu`; it
    contains `new-list`, `new-group`, `new-board`, `new-smart` and `home-edit-start`; there is no
    `home-add` and no `home-edit`.
  - `edit mode rows show a gear and no count`: after pressing `home-edit-start`, there is no row
    count text and there is a `settings-list-0` button.
  - `edit mode shows Done instead of the menu`.
- [ ] **Step 3: Run** `npx jest src/features/home/__tests__/rows.test.tsx`. Expected: FAIL.
- [ ] **Step 4: Implement:**
  - the root-cause fix;
  - one trailing `ToolbarItem`, holding `Menu` when not editing and `Button` "Done" when editing;
  - in `Row`, when `edit`: no count, and `gearshape` in place of `info.circle` (the button opens
    the same editor as today until Task 17 replaces it);
  - in `Tiles`: remove the extra horizontal inset, so the grid's outer edges match the "My Lists"
    section;
  - on device, compare against the section edges and adjust `listRowInsets` on the tile row.
- [ ] **Step 5: Run the tests.** Expected: PASS. Update `e2e/lib.sh` and `02-lists.sh`:
  - `home-add` → `home-menu`;
  - `home-edit` → `home-menu` then `home-edit-start`, or `home-edit-done`.
- [ ] **Step 6: Commit** with the message "Replace Home Edit and + with one menu and fix doubled
  toolbar items (spec 1-3, 6)".

### Task 4: Tag colours and the My Tags section

**Files:**
- Create: `src/ui/tagColor.ts`
- Create: `src/ui/components/TagPill.tsx`
- Modify: `src/features/home/home.ts` (add `myTags`)
- Modify: `src/features/home/HomeScreen.tsx`: replace the horizontal "Tags" strip
- Test: `src/ui/__tests__/tagColor.test.ts` (create)
- Test: `src/features/home/__tests__/home.test.ts`

**Interfaces:**
- Produces: `TAG_PALETTE: readonly string[]`: iOS system colours that read on light and dark
  backgrounds, at least 10.
- Produces: `tagColor(tag: string, deckLabels: readonly { title: string; color: string }[]): string`.
  - `deckLabels` is every board's labels, flattened in Home board order.
  - If a label matches, return `'#' + color` with any leading `#` stripped first. "Matches" means
    `title.trim().toLowerCase() === tag.trim().toLowerCase()`.
  - Otherwise return `TAG_PALETTE[hash(tag.trim().toLowerCase()) % length]`. The hash is
    FNV-1a 32-bit.
- Produces: `TagPill({ tag, color }: { tag: string; color: string })`: a capsule, built like
  `Badge` in `src/features/deck/Cards.tsx` with `badgeBackground`/`badgeInk`. Move those two
  helpers to `src/ui/theme.ts` and re-export them from `features/deck/board.ts`.
- Produces: `myTags(tags: readonly TagCount[], boards: readonly DeckBoard[]): { key: string; tag: string; color: string }[]`.
  - It is the union of task tags and every board's label titles, deduplicated by the trimmed
    lower-case key.
  - It uses the deck spelling when one exists.
  - It is sorted with `foldText`.
  - `color` comes from `tagColor`.

- [ ] **Step 1: Write failing tests:**
  - `tagColor returns the first board's label colour`: two boards both have "home"; the first
    board's colour wins.
  - `tagColor matches case and surrounding spaces`: `"  Home "` matches label `"home"` (Review
    Focus 5).
  - `tagColor is stable and in the palette`: the same input gives the same output, and the output
    is a member of `TAG_PALETTE`.
  - `myTags merges task tags and deck labels once, deck spelling first`.
- [ ] **Step 2: Run** `npx jest src/ui src/features/home/__tests__/home.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `tagColor`, `TAG_PALETTE`, `myTags` and `TagPill`.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: HomeScreen.** Add a `Section` with header `<Heading>My Tags</Heading>`, after
  "My Decks":
  - one `Row` per `myTags` entry: `icon="tag.fill"`, `color` from the entry, **no count**;
  - testID `tag-<i>`;
  - tap → `navigate('tag:' + tag)`;
  - in edit mode, the row shows the gear, testID `settings-tag-<i>`, a no-op until Task 18.

  Delete the old horizontal `ScrollView` strip.
- [ ] **Step 6: Commit** with the message "Add tag colours and a My Tags list on Home (spec 7, 13)".

**Stage 1 check:**
1. Run `npx jest`, `npx tsc --noEmit` and `npx expo lint`.
2. Ask the owner to check, with sample data:
   - drag reorder: instant, with no dimming;
   - no jump on launch, on return and on pull-to-refresh;
   - one ••• menu;
   - tiles aligned;
   - My Tags.

---

## Stage 2: List screen

### Task 5: The collapsed subtask count covers every level

**Files:**
- Modify: `src/features/tasks/listLogic.ts:86-95` (the `counts` loop)
- Test: `src/features/tasks/__tests__/listLogic.test.ts`

- [ ] **Step 1: Write the failing test** `collapsed parent counts all descendants`:
  - tasks a→b, b→c, b→d, d→e, all open;
  - with `a` collapsed, the row `a` has `collapsedCount === 4`.

  Add a second case with `showCompleted: false` and `e` completed, where the count is 3. The rule
  for which tasks count stays the same.
- [ ] **Step 2: Run** `npx jest src/features/tasks/__tests__/listLogic.test.ts`. Expected: FAIL
  (1).
- [ ] **Step 3: Implement.** For each counted task, walk up its `effectiveParent` chain, with
  cycle protection as in `ancestors()`, and increment each collapsed ancestor.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit** with the message "Count all subtask levels on a collapsed task (spec 12)".

### Task 6: Remove sections from the UI

**Files:**
- Modify: `src/features/tasks/listLogic.ts`
  - drop the `sections` and `membership` parameters;
  - return a single row array instead of `{ section, rows }[]` groups.
- Modify: `src/features/tasks/TaskListScreen.tsx`
  - section headers;
  - `local.assign`;
  - `groups.at(-1)`;
  - `savingSections`.
- Modify: `src/features/tasks/TaskListToolbar.tsx`: "Add Section"
- Modify: `src/features/tasks/useListMeta.ts`: keep prefs, drop sections and membership
- Modify: `src/features/tasks/details/TaskDetailsSheet.tsx`
  - "Loading sections…";
  - `retry-sections`;
  - `SectionPicker`.
- Modify: `src/features/tasks/details/session.ts`: stop loading sections
- Modify: `src/features/smart/*`: only where they read list sections. `src/features/smart/sections.ts`
  is the smart view's own grouping; leave it if unrelated.
- Delete: `src/features/tasks/details/SectionPicker.tsx`
- Tests: update `listLogic.test.ts`, `listMeta.test.ts` and any test passing sections.

**Interfaces:**
- Produces: `listRows(tasks, options, sort, draft?)` (or the existing name, minus two parameters)
  returns `ListRow[]`.
- `LocalMeta.getSections`/`setSections`/`getMembership`/`setMembership` stay in
  `src/data/local`. Stored data is left in place (spec 8 call). Delete them only if, at the end of
  this task, `grep -rn "getSections\|getMembership" src` finds no caller except their own tests.
  In that case, delete the methods and their tests in the same commit.

- [ ] **Step 1:** Change the `listLogic` tests to the new signature and a flat-array result.
  Delete the section-grouping tests. Run them. Expected: FAIL (signature).
- [ ] **Step 2:** Implement the `listLogic` change. Run them. Expected: PASS.
- [ ] **Step 3:** Remove the section UI and loading from the files listed. Then run
  `npx tsc --noEmit`. Expected: no errors.
- [ ] **Step 4:** Run `npx jest src/features/tasks src/data`. Expected: PASS.
- [ ] **Step 5: Commit** with the message "Remove list sections from the app (spec 8)".

### Task 7: List toolbar: no status line, List Settings, search this list

**Files:**
- Modify: `src/features/tasks/TaskListToolbar.tsx`
  - remove the `status` prop and its rendering;
  - "Show List Info" → "List Settings" with `gearshape`;
  - add a search button.
- Modify: `src/features/tasks/TaskListScreen.tsx`: search state, row filtering, the bottom search
  field
- Create: `src/ui/components/BottomSearchField.tsx`
- Modify: `src/features/tasks/__tests__/syncStatus.test.ts`: delete it if `syncStatus` has no
  other user, otherwise keep it
- Test: `src/features/tasks/__tests__/listLogic.test.ts`

**Interfaces:**
- Produces: `filterRows(rows: ListRow[], tasks: TaskMap, query: string): ListRow[]` in
  `listLogic.ts`:
  - it keeps rows whose task title or notes contain the query, compared with `foldText` from
    `src/model`;
  - it also keeps their ancestors, so nesting stays readable;
  - an empty or whitespace query returns `rows` unchanged.
- Produces: `BottomSearchField({ query, onChange, onCancel, placeholder })`.
  - First, check whether v58 `searchable` supports a bottom or toolbar placement in a pushed
    destination. If it does, use `searchable` and make this component a thin wrapper.
  - If it doesn't, build a `TextField` in an `HStack` at the bottom of the screen's `ZStack`. It
    autofocuses, has a "Cancel" `Button`, and moves up with the keyboard.
- Produces testIDs:
  - `list-search`: the toolbar button, `systemImage="magnifyingglass"`, placed **before** the
    ••• menu;
  - `list-search-field`;
  - `list-search-cancel`;
  - `list-settings`: the renamed menu item.

- [ ] **Step 1: Write failing tests:**
  - `filterRows keeps matches and their ancestors`;
  - `filterRows ignores case and diacritics`;
  - `blank query returns rows unchanged`.
- [ ] **Step 2: Run** `npx jest src/features/tasks/__tests__/listLogic.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement `filterRows`.** Run it. Expected: PASS.
- [ ] **Step 4: UI:**
  - the toolbar changes;
  - the bottom search field;
  - while a query is active, the list shows `filterRows(...)` and the add bubble is hidden.

  `list-settings` keeps opening today's list editor until Task 17.
- [ ] **Step 5:** Run `npx jest src/features/tasks` and `npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 6: Commit** with the message "Add list search and List Settings; drop the list
  status line (spec 9-11)".

### Task 8: Tag pills on task rows

**Files:**
- Modify: `src/features/tasks/TaskRowDetails.tsx`
  - `rowMetadata` no longer emits `#tag` text;
  - render a `TagPill` row.
- Modify: `src/features/tasks/TaskRow.tsx`: it receives `deckLabels` for colours
- Provide `deckLabels`: a small React context `TagColorContext` in `src/ui/tagColor.ts` (value:
  the flattened labels), set in `src/Root.tsx` from `boards`
- Test: `src/features/tasks/__tests__/listLogic.test.ts`, or a new
  `src/features/tasks/__tests__/rowMetadata.test.ts`

**Interfaces:**
- Consumes: `TagPill`, `tagColor` (Task 4).
- Produces: `rowMetadata(task: Task, count?: number): string[]`: subtasks text only, no tags.
- Produces: `useTagColor(): (tag: string) => string`.

- [ ] **Step 1: Write the failing test** `rowMetadata omits tags`: a task with tags `a` and `b`
  and count 2 gives `['2 subtasks']`.
- [ ] **Step 2: Run it.** Expected: FAIL.
- [ ] **Step 3: Implement it.** Render the pills in an `HStack(spacing: 4)` under the title,
  with the same placement as the old metadata line.
- [ ] **Step 4:** Run `npx jest src/features/tasks`. Expected: PASS.
- [ ] **Step 5: Commit** with the message "Show tags as coloured pills on task rows (spec 13)".

**Stage 2 check:**
1. Run `npx jest`, `npx tsc --noEmit` and `npx expo lint`.
2. Ask the owner to check:
   - no sections and no bottom status line;
   - list search;
   - the List Settings item;
   - pills;
   - the 4-subtask example.

---

## Stage 3: Shared details sheet (tasks)

### Task 9: Recent tags and the tag combobox

**Files:**
- Modify: `src/data/local/index.ts`: add the recent-tags methods
- Test: `src/data/__tests__/local.test.ts`
- Modify: `src/features/tasks/details/draft.ts`: replace `tagSuggestions` with `tagOptions`
- Test: `src/features/tasks/details/__tests__/` (the existing draft tests)
- Create: `src/ui/details/TagCombobox.tsx`
- Modify: `src/features/tasks/details/TaskDetailsSheet.tsx` and `src/features/tasks/ListPanel.tsx`:
  use `TagCombobox`
- Delete: `src/features/tasks/details/TagEditor.tsx`

**Interfaces:**
- Produces: `LocalMeta.getRecentTags(): Promise<string[]>`, most recent first.
- Produces: `LocalMeta.noteTagsUsed(tags: readonly string[]): Promise<string[]>`. It moves each
  tag to the front, deduplicates by `trim().toLowerCase()` and caps the list at **10**. Storage
  key: `recentTags`.
- Produces: `tagOptions({ known, recent, applied, typed, limit }): string[]`:
  - `known: readonly { tag: string; count: number }[]`;
  - `recent: readonly string[]`;
  - `applied: readonly string[]`;
  - `typed: string`;
  - `limit = 5`.

  Behaviour:
  - Applied tags are excluded.
  - With an empty `typed`: the recent tags first, then the most-used `known` tags, capped at
    `limit`.
  - With text typed: a `foldText` substring match over known and recent, ordered recent first,
    then by count.
- Produces: `TagCombobox` with these props:
  - `{ applied: string[]; onChange(tags: string[]): void; options(typed: string): string[]; color(tag: string): string; placeholder: string; onCreate?(name: string): void; testID: string }`.
  - It renders the applied `TagPill`s; tapping a pill removes it. testID:
    `${testID}-remove-<tag>`.
  - Then a `TextField` (`${testID}-field`).
  - **While the field is focused,** option rows (`${testID}-option-<i>`) sit directly below it in
    the same `Section`. Each row is a full-width `Button` showing a `TagPill`.
  - Return on an exact match applies it.
  - Return on a new name calls `onCreate` if one is given. Otherwise it applies the new name
    through `addTag`.

- [ ] **Step 1: Write failing tests:**
  - `local.test.ts`: `noteTagsUsed keeps 10 most recent, case-insensitively unique`.
  - draft tests: `tagOptions empty query shows recent then most used, max 5`,
    `tagOptions excludes applied`, and
    `tagOptions filters by substring ignoring case and diacritics`.
- [ ] **Step 2: Run** `npx jest src/data/__tests__/local.test.ts src/features/tasks/details`.
  Expected: FAIL.
- [ ] **Step 3: Implement** the `LocalMeta` methods and `tagOptions`. Delete `tagSuggestions` and
  its tests. Run the tests. Expected: PASS.
- [ ] **Step 4: Build `TagCombobox`** and use it in `TaskDetailsSheet` and `ListPanel`.
  - Call `noteTagsUsed(newlyAdded)` when the sheet's Done saves.
  - Delete `TagEditor.tsx`.
- [ ] **Step 5:** Run `npx jest src/features/tasks` and `npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 6: Commit** with the message "Replace tag suggestions with a combobox of recent tags
  (spec 18)".

### Task 10: Reminders-style Date and Time rows

**Files:**
- Modify: `src/features/tasks/details/DueDatePicker.tsx`
- Modify: `src/features/tasks/details/dueLogic.ts` (add `dueSubtitle`)
- Modify: `src/ui/components/DetailToggle.tsx`
  - add an optional `subtitle?: string` (blue, `tint`);
  - add an optional `onPressLabel?: () => void`.
- Test: `src/features/tasks/__tests__/dueControls.test.tsx` and the dueLogic tests

**Interfaces:**
- Produces: `dueSubtitle(due: string | undefined, locale?: string): { date?: string; time?: string }`.
  - The date uses `Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })`.
  - The time uses `{ hour: 'numeric', minute: '2-digit' }`.
  - For an all-day due date, `time` is undefined.
- Produces: `DueDatePicker` with the same props as today. It gains internal `calendarOpen` and
  `timeOpen` state:
  - both open when their toggle is switched on;
  - tapping the row label flips them.
- Produces testIDs: kept, plus `due-date-row` and `due-time-row` (the label buttons).

- [ ] **Step 1: Write failing tests:**
  - `dueSubtitle formats a timed due in the given locale`: check `'en-US'` with a fixed instant.
    Assert both parts contain the expected weekday and time.
  - `dueSubtitle omits time for all-day`.
  - `dueControls.test.tsx`: `tapping the Date row collapses and expands the calendar`.
  - `dueControls.test.tsx`: `quick picks render in one HStack`. Find the `HStack` that contains all
    four `quick-*` buttons.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement:**
  - quick picks in one `ScrollView(axes="horizontal")` → `HStack(spacing: 8)`, with the leading
    padding equal to the row's text inset;
  - drop the `columns` computation.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit** with the message "Make Date and Time rows work like Reminders (spec 17)".

### Task 11: Shared details frame and the List row at the bottom

**Files:**
- Create: `src/ui/details/DetailsSheetFrame.tsx`
- Create: `src/ui/details/PickerRow.tsx`
- Modify: `src/features/tasks/details/TaskDetailsSheet.tsx`: use the frame
- Modify: `src/features/tasks/details/ListPicker.tsx`: render through `PickerRow`; move it after
  `SubtaskList`
- Test: `src/features/tasks/details/__tests__/` (add `frame.test.tsx`)

**Interfaces:**
- Produces: `DetailsSheetFrame` with these props:
  - `{ isPresented; onCancel(): void; onDone(): void; doneDisabled?: boolean; dirty: boolean; children; testIDPrefix: string }`.
  - It renders a `BottomSheet` with today's `TaskDetailsSheet` header.
  - The header has a leading **Cancel** (`${testIDPrefix}-cancel`), the "Details" title, and a
    trailing bold **Done** (`${testIDPrefix}-done`).
  - Below the header is a `Form`.
  - Swipe-down behaves like today's task sheet: `interactiveDismissDisabled` when `dirty`, and the
    same discard confirmation.
  - Move that logic here from `TaskDetailsSheet` and don't copy it.
- Produces: `PickerRow` with these props:
  - `{ label: string; value: string; icon: string; color: string; testID: string; children /* Menu items */ }`.
  - It shows a `Menu` whose label is an `HStack`: a round badge (`Badge` from
    `src/features/home/Editor.tsx`, moved to `src/ui/components/Badge.tsx`), the label, a
    `Spacer`, the value in secondary text, and a `chevron.right`.
- The task sheet keeps the testIDs `details-done` and `details-title` (the prefix is `details`).
  It adds `details-cancel`.

- [ ] **Step 1: Write failing tests** in `frame.test.tsx`:
  - `frame shows Cancel, Details and Done`;
  - `Cancel calls onCancel`.

  Also: `task sheet renders the List row after subtasks`, checked by the order of testIDs
  `list-picker` and the subtask field.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement** the frame, `PickerRow` and `Badge`, and refactor `TaskDetailsSheet`.
- [ ] **Step 4:** Run `npx jest src/features/tasks src/features/home`. Expected: PASS.
- [ ] **Step 5: Commit** with the message "Extract a shared details sheet frame and Reminders-style
  List row (spec 14, 15, 20)".

**Stage 3 check:**
1. Run `npx jest`, `npx tsc --noEmit` and `npx expo lint`.
2. Ask the owner to check the task details:
   - Cancel and Done;
   - the date rows and pills;
   - the tag combobox;
   - the List row at the bottom.

---

## Stage 4: Card sheet

### Task 12: Card draft model

**Files:**
- Create: `src/data/deck/cardDraft.ts` (export it from `src/data/deck/index.ts`)
- Test: `src/data/deck/__tests__/cardDraft.test.ts`

**Interfaces:**
- Produces: `interface CardDraft { title: string; description: string; duedate: string | null; labelIds: number[]; stackId: number; done: boolean }`.
- Produces: `cardDraftOf(card: DeckCard): CardDraft`.
- Produces: `type CardWrite`, a union of:
  - `{ kind: 'fields'; patch: CardEdit }`, where `CardEdit` comes from `boardController.ts` and
    holds the title and/or due date;
  - `{ kind: 'description'; markdown: string }`;
  - `{ kind: 'label'; labelId: number; on: boolean }`;
  - `{ kind: 'done'; done: boolean }`;
  - `{ kind: 'move'; stackId: number }`.
- Produces: `cardWrites(base: CardDraft, draft: CardDraft): CardWrite[]`, in this order: fields,
  description, labels (removals then additions), done, move. A field is included only if it
  differs with `!==`. Strings are not normalized, apart from title trimming: the title is trimmed,
  and a blank title keeps the base title.

- [ ] **Step 1: Write failing tests:**
  - `no changes, no writes`: `cardWrites(d, { ...d })` gives `[]`;
  - `cancel-equivalent draft with same labels in different order gives no label writes`;
  - `orders writes fields, description, labels, done, move`;
  - `blank title keeps base and emits nothing for title`;
  - `description identical by bytes emits nothing`.

  The first two are Review Focus 3.
- [ ] **Step 2: Run** `npx jest src/data/deck/__tests__/cardDraft.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement it.**
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit** with the message "Add a card draft and its ordered writes (spec 14)".

### Task 13: Card due adapter and the done-column rule

**Files:**
- Modify: `src/features/deck/details.ts`
- Modify: `src/features/deck/board.ts`
- Test: `src/features/deck/__tests__/details.test.ts` and `board.test.ts`

**Interfaces:**
- Produces: `cardDueToPicker(duedate: string | null): string | undefined`. It converts a Deck due
  date to the `Task.due` shape `DueDatePicker` expects:
  - a Deck value without `T` gives an all-day `YYYY-MM-DD`;
  - otherwise it gives the UTC instant.

  Reuse `toDeckDate` and `changeDue` semantics.
- Produces: `pickerToCardDue(value: string | undefined): string | null`, the inverse. It must
  round-trip with `cardDueToPicker` for both shapes.
- Produces: `hasDoneColumn(stacks: readonly DeckStack[]): boolean`, in `board.ts`.

- [ ] **Step 1: Write failing tests:**
  - `round-trips an all-day and a timed due`;
  - `null ↔ undefined`;
  - `hasDoneColumn true when any stack isDoneColumn`.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement them.** Run them. Expected: PASS.
- [ ] **Step 4: Commit** with the message "Adapt card due dates to the shared date rows; detect
  done columns".

### Task 14: Inline card description (approach C)

**Files:**
- Create: `src/features/deck/CardDescriptionField.tsx`: replaces `CardDescription`
- Modify: `src/features/deck/editor/MarkdownDescriptionField.tsx`
  - add `onFocusChange?(focused: boolean)`;
  - add `autoFocus`, which already exists.
- Delete: `src/features/deck/CardDescription.tsx`, `useDescriptionNavigation`, and the editable
  TipTap paths no longer reachable:
  - the `fullscreen` layout;
  - the toolbar buttons in `DescriptionEditorDom.tsx`;
  - `chooseEditorMode`, if it has no remaining caller.

  Keep the read-only `DescriptionEditor` with `editable={false}` and `layout="inline"`.
- Test: `src/features/deck/__tests__/CardDescription.test.tsx`: rewrite it for the new component

**Interfaces:**
- Produces: `CardDescriptionField` with these props:
  - `{ markdown: string; draft: string; onChange(markdown: string): void; docKey: string }`.
  - `markdown` is the card's server text. `draft` is the sheet's current value.
  - **Not editing:** when `draft` is non-empty, show the read-only `DescriptionEditor` (key
    `docKey + draft`) and a tap target (`card-description-edit`) over the non-link area. When it
    is empty, show the placeholder field.
  - **Editing:** a `MarkdownDescriptionField` (`markdown-description`), autofocused, which reports
    every change to `onChange`. When it loses focus, the component goes back to not-editing.
- The description is part of the card draft (Task 12): the sheet writes it on Done, only when
  `cardWrites` includes it, through `controller.saveDescription(id, { original, markdown, plain: true })`.
- Failed-save draft recovery (`descriptionDraft`, Resume, Discard) moves into this field:
  `resume-description` and `discard-description-draft` keep their testIDs.

- [ ] **Step 1: Write failing tests:**
  - `tapping the description shows the markdown field focused`;
  - `typing calls onChange with raw markdown`;
  - `unedited description with trailing whitespace and CRLF yields no description write`. This
    uses `cardWrites` with the draft built from `card.description` byte for byte (Review
    Focus 4).
- [ ] **Step 2: Run** `npx jest src/features/deck`. Expected: FAIL.
- [ ] **Step 3: Implement it,** and delete the dead editor paths. `npx tsc --noEmit` must stay
  clean.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit** with the message "Edit card descriptions in place as Markdown (spec 16)".

### Task 15: Card details sheet replaces CardScreen

**Files:**
- Create: `src/features/deck/CardDetailsSheet.tsx`
- Modify: `src/features/deck/CardComments.tsx`: the `CommentField` renders as the last row inside
  `Comments`, for all sizes
- Modify: `src/features/deck/CardLabels.tsx`: use `TagCombobox` with `onCreate` → today's "New
  Label…" page, prefilled
- Modify: `src/Root.tsx`
  - remove the `card:` and `description` destinations and `useDescriptionNavigation`;
  - hold `openCard` state `{ boardId, cardId } | null`;
  - render one `CardDetailsSheet`;
  - flush the board controller and `refreshDueItems` when the sheet closes, replacing the
    `previousCardBoard` effect.
- Modify: `src/features/smart/card.ts` / `actOnCard`: open the sheet instead of pushing a route
- Delete: `src/features/deck/CardScreen.tsx`
- Modify: `AGENTS.md` (Navigation section) and `README.md`: cards open as a sheet, and there is
  no `card:` or `description` route
- Modify: `e2e/flows/04-deck.sh`:
  - `edit-markdown`/`save-description` → `card-description-edit`, typing, `card-done`;
  - `open-card-*` is kept.
- Test: `src/features/deck/__tests__/polish.test.tsx` and a new `cardSheet.test.tsx`

**Interfaces:**
- Consumes:
  - `DetailsSheetFrame` and `PickerRow` (Task 11);
  - `DueDatePicker` (Task 10) with `cardDueToPicker`/`pickerToCardDue` (Task 13);
  - `TagCombobox` (Task 9);
  - `cardDraftOf`/`cardWrites` (Task 12);
  - `CardDescriptionField` (Task 14);
  - `hasDoneColumn` (Task 13).
- Produces: `CardDetailsSheet` with props
  `{ controller: DeckBoardController; cardId: number | null; onClose(): void }`, laid out as:
  - frame prefix `card`, giving the testIDs `card-cancel` and `card-done`;
  - **Section 1:**
    - an `HStack` with a `CompletionCircle` (testID `card-complete`), only when
      `!hasDoneColumn(stacks)`, and the title `TextField` (`card-title`);
    - `CardDescriptionField`;
  - **Section 2:** `DueDatePicker`;
  - **Section 3:** a Labels `TagCombobox` (`card-labels`);
  - **Section 4:** `Comments` with the composer inside;
  - **Section 5:** a `PickerRow` "Column" (`card-column`): the board colour and the
    `rectangle.stack` icon;
  - **Section 6:** `Archive Card` (`archive-card`) and `Delete Card` (`delete-card`, destructive).
    Each acts immediately after its existing confirmation alert, then calls `onClose()` without
    applying the draft.
- **Done** applies `cardWrites(cardDraftOf(card), draft)` in order, through:
  - `updateCard`;
  - `saveDescription`;
  - `assignLabel`/`unassignLabel`;
  - `setDone`;
  - `moveCardToStackEnd`.

  Then it calls `onClose()`. **Cancel** calls `onClose()`.
- Comments post immediately, as today.

- [ ] **Step 1: Write failing tests** in `cardSheet.test.tsx`, using a `DeckBoardController` over
  `memoryServer`, as in the `boardController` tests:
  - `Done with no changes calls no controller writes`;
  - `Cancel after changing column and done writes nothing`;
  - `Done applies title then move`;
  - `complete circle hidden on boards with a done column`.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement** the sheet, then the Root and Smart wiring. Delete `CardScreen`.
- [ ] **Step 4:** Run `npx jest` and `npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5:** Update `AGENTS.md`, `README.md` and `e2e/flows/04-deck.sh`.
- [ ] **Step 6: Commit** with the message "Open cards in a draft details sheet like tasks
  (spec 14-16, 19-21)".

**Stage 4 check:**
1. Run `npx jest`, `npx tsc --noEmit` and `npx expo lint`.
2. Ask the owner to check the card sheet:
   - Cancel and Done;
   - the description;
   - the comment box;
   - the Column row;
   - the done circle;
   - and compare it side by side with a task.

---

## Stage 5: Deck board

### Task 16: Board screen extends the list screen

**Files:**
- Modify: `src/features/deck/DeckBoardScreen.tsx`
- Modify: `src/features/deck/Cards.tsx`
- Modify: `src/features/deck/board.ts`: `PageDots` placement only
- Modify: `e2e/flows/04-deck.sh` (`jump-menu` stays as the testID)
- Test: `src/features/deck/__tests__/polish.test.tsx` and `board.test.ts`

**Interfaces:**
- Consumes: `BottomSearchField` and `filterRows`-style matching (Task 7). Add
  `filterCards(cards: DeckCard[], query: string): DeckCard[]` to `board.ts`, matching titles and
  descriptions with `foldText`, test-first.
- Consumes: `hasDoneColumn` (Task 13).
- Produces:
  - a toolbar: `board-search` (`magnifyingglass`) before `board-menu`;
  - the board ••• menu holds only `board-settings` ("Board Settings", `gearshape`) and
    `board-refresh`;
  - `Header` without the card count and without the column ••• menu;
  - in Columns view:
    - no `add` `TabView.Tab`;
    - `onSelectionChange` never receives `'add'`;
    - `select(undefined)` is removed;
    - `Jump` is a `Menu` with an `Image(systemName: "rectangle.stack")` child and no label text,
      tinted `accent` (keep `jump-menu`);
    - `PageDots` sits in the outer `ZStack` at `alignment="bottom"`, with bottom padding clear of
      `AddBubble`;
  - `CardRow`:
    - the comment `Image` uses `font({ textStyle: 'footnote' })`, matching its count;
    - row metrics and metadata follow `TaskRow` (audit both and list the differences in the
      commit message);
    - the Columns-view per-row ••• menu (`card-menu-<id>`) stays, and its Mark Done entry and the
      list-view swipe Mark Done follow `!hasDoneColumn(stacks)`;
  - with no columns: the `EmptyState` "Add Column" button opens Board Settings (Task 17). Until
    Task 17, it calls `show({ kind: 'Add Column' })`.

- [ ] **Step 1: Write failing tests:**
  - `filterCards matches title and description ignoring case and diacritics`;
  - `polish.test.tsx`: `column header has no count`;
  - `polish.test.tsx`: `columns view has no add page`;
  - `polish.test.tsx`: `jump has no text label`;
  - `polish.test.tsx`: `Mark Done hidden on done-column boards`.
- [ ] **Step 2: Run** `npx jest src/features/deck`. Expected: FAIL.
- [ ] **Step 3: Implement it.**
- [ ] **Step 4:** Run `npx jest src/features/deck` and `npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5: The tag view shows cards** (spec 7 call):
  - add `cardsWithLabel(boards: { board: DeckBoard; stacks: DeckStack[] }[], tag: string): (DeckCard & { boardId: number })[]`
    to `src/features/smart/logic.ts`, test-first: the test `matches label titles
    case-insensitively and skips archived cards`;
  - in `SmartScreen`'s `tag:` route, load the stacks of boards whose `labels` contain the tag
    (through `Root`'s board controllers' `refresh()`), and list those cards after the tasks, as
    the due views already mix in cards;
  - tapping a card opens the card sheet.
- [ ] **Step 6: Commit** with the message "Make the board screen extend the list screen and list
  tagged cards (spec 7, 22-25)".

**Stage 5 check:**
1. Run `npx jest`, `npx tsc --noEmit` and `npx expo lint`.
2. Ask the owner to compare the board list view with a task list, and check the Columns view:
   - dots;
   - Jump;
   - no add page;
   - no counts.

---

## Stage 6: Settings

### Task 17: List, board and group Settings sheets

**Files:**
- Create: `src/ui/details/SettingsSheet.tsx`: the shared frame and the name, colour and icon top
- Create: `src/features/deck/BoardSettings.tsx`. It reuses the `BoardSheet` panels: Rename/Recolour
  becomes the top part, then Columns, then Labels, then Archive and Delete.
- Modify: `src/features/home/Editor.tsx`: `HomeEditor` renders the list and group content inside
  `SettingsSheet`; Delete List becomes the destructive row
- Modify: `src/features/deck/BoardSheet.tsx`: keep only "Move to" and the alerts; the rest moves
  to `BoardSettings`
- Modify: `src/features/home/HomeScreen.tsx`: the gears open settings
- Modify: `src/features/tasks/TaskListScreen.tsx`: `list-settings` opens settings
- Modify: `src/features/deck/DeckBoardScreen.tsx`: `board-settings` and the empty-board "Add
  Column" open settings
- Test: `src/features/deck/__tests__/polish.test.tsx` and `src/features/home/__tests__/rows.test.tsx`

**Interfaces:**
- Produces: `SettingsSheet` with these props:
  - `{ title: string; name; color; icon?; onSave(draft): void; onCancel(): void; children /* extra sections */ }`;
  - testIDs `settings-name`, `settings-color`, `settings-save` and `settings-cancel`.
- Produces: `BoardSettings` with props `{ controller: DeckBoardController; onClose(): void }`.
  - Columns `List.ForEach` with `onMove` → `controller.moveStack`.
  - Each column row has rename (`column-rename-<id>`) and delete (`column-delete-<id>`, confirmed).
  - It has an `add-column` row, the Labels panel, `archive-board` and `delete-board`.

- [ ] **Step 1: Write failing tests:**
  - `board menu has only Board Settings and Refresh`;
  - `Home gear opens list settings`;
  - `board settings lists columns with add, rename and delete`.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement it.**
- [ ] **Step 4:** Run `npx jest` and `npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5: Commit** with the message "Move list, board and group editing into Settings sheets
  (spec 26)".

### Task 18: Tag rename and delete everywhere

**Files:**
- Modify: `src/model/tree.ts`, or a new `src/model/tags.ts` exported from `src/model/index.ts`
- Test: `src/model/__tests__/tags.test.ts`
- Modify: `src/data/accountStore.ts` (add `editTag`)
- Test: `src/data/__tests__/accountStore.test.ts`
- Create: `src/data/deck/labels.ts`
- Test: `src/data/deck/__tests__/labels.test.ts`
- Create: `src/features/home/TagSettings.tsx`
- Modify: `src/features/home/HomeScreen.tsx`: `settings-tag-<i>` opens it

**Interfaces:**
- Produces: `retagTasks(tasks: TaskMap, from: string, to: string | null): { tasks: TaskMap; changed: string[] }`.
  - Matching is by the trimmed lower-case key.
  - `to === null` removes the tag.
  - If `to` already exists on a task, the task keeps one copy and the existing spelling (merge).
  - **A case-only rename replaces the spelling** (Review Focus 1).
  - Untouched tasks are the same object references.
- Produces: `AccountStore.editTag(from: string, to: string | null): Promise<{ changed: number; skippedReadOnly: number; failedLists: string[] }>`.
  - For each writable list with matching tasks: `dispatch(url, { type: 'setTasks', tasks })`, then
    `flush()`.
  - Read-only lists are counted in `skippedReadOnly` and not touched.
  - A list whose flush fails is added to `failedLists`, and the method continues.
- Produces: `editLabelEverywhere(api: DeckApi, boards: readonly DeckBoard[], from: string, to: string | null): Promise<{ boards: number; failedBoards: number[] }>`.
  - **Rename:** `updateLabel`.
  - **Merge**, when the board already has `to`: for every card carrying the old label (from
    `listStacks(boardId)` cards), `assignLabel` the existing label, then `deleteLabel` the old one.
  - **Delete:** `deleteLabel`.
  - Afterwards, Home reloads its boards, and every open `DeckBoardController` in `Root`'s
    `controllers` map refreshes.
- Produces: `TagSettings` with props
  `{ tag: string; scope: { tasks: number; boards: number; readOnly: number }; onRename(to: string): void; onDelete(): void; onClose(): void }`.
  - A `BottomSheet` with a name field, `tag-rename`, `tag-delete`, and a confirmation alert. The
    alert's copy:
    - **rename:** "Rename ‘{tag}’ on {n} reminders and {m} boards?";
    - **delete:** "Delete ‘{tag}’ from {n} reminders and {m} boards?";
    - in both, when read-only lists are skipped, append " {k} read-only lists are skipped.".
  - Partial failures show `ErrorBanner` with "{x} lists or boards couldn’t be updated. Pull to
    refresh to retry.".

- [ ] **Step 1: Write failing tests:**
  - `retagTasks renames case-insensitively`;
  - `case-only rename changes spelling, does not delete`;
  - `merge keeps one copy`;
  - `delete removes`;
  - `untouched tasks keep identity`.
- [ ] **Step 2: Run** `npx jest src/model/__tests__/tags.test.ts`. Expected: FAIL. **Step 3:**
  Implement it. Run it. Expected: PASS.
- [ ] **Step 4: Write failing tests** in `accountStore.test.ts`, using the existing memory server
  fixtures:
  - `editTag rewrites matching tasks in writable lists only`;
  - `editTag preserves unknown properties and PRIORITY`, by comparing the serialized VTODO
    besides CATEGORIES;
  - `editTag reports a failed list and continues`.

  Run them. Expected: FAIL. **Step 5:** Implement it. Run it. Expected: PASS.
- [ ] **Step 6: Write failing tests** in `labels.test.ts`, using `memoryServer`:
  - `renames label on every board having it, case-insensitively`;
  - `merges into an existing label and moves cards`;
  - `deletes label`;
  - `case-only rename on a board updates, does not merge`.

  Run them. Expected: FAIL. **Step 7:** Implement it. Run it. Expected: PASS.
- [ ] **Step 8: Build `TagSettings`** and wire it from Home. Compute the scope from `tagIndex`
  counts, the boards' labels and read-only lists.
- [ ] **Step 9:** Run `npx jest` and `npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 10: Commit** with the message "Rename and delete tags across lists and boards
  (spec 7)".

### Task 19: Final checks and the e2e run

**Files:**
- Modify: `e2e/lib.sh` and `e2e/flows/*.sh`: anything still referencing removed IDs
  (`grep -n "home-add\|home-edit\b\|edit-markdown\|save-description\|cancel-description\|section" e2e`)
- Modify: `HANDOFF.md`, `MORNING_TEST.md` and `docs/spikes/PLANNER_HANDOFF.md` §4: record the
  owner's new preferences from the spec (••• menus, sheets for cards, no sections, combobox)

- [ ] **Step 1:** Fix the e2e references. Then run `npx jest`, `npx tsc --noEmit` and
  `npx expo lint`. Expected: all clean.
- [ ] **Step 2:** One Expo Simulators session: `e2e/demo-smoke.sh` and `e2e/run-flows.sh`,
  following AGENTS.md:
  - `--max-idle-time-minutes 5`;
  - `eas simulator:stop` at the end;
  - delete `.env.eas-simulator`.

  Expected: all flows pass.
- [ ] **Step 3:** Run `scripts/leak-check.sh`. Expected: clean.
- [ ] **Step 4: Commit** with the message "Update docs and e2e flows for the December UI round".
