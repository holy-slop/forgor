# Handoff to the planner: from spikes to the full implementation

Written 2026-12-15 at the end of Spike 2, for the agent that plans the full v1 implementation.

> **Historical.** Kept as written, except for links. Since then the v1 cleanup (task C1) removed
> flag and priority, the write guard (now `scripts/lib/testScope.ts` for the agents' scripts only),
> the developer toggles, `modules/ui-extras`, the mock data and Spike 1's Android screen, renamed
> the app to Forgor (new bundle id, see `app.json`) and moved the code: `src/ui/*` is now
> `src/features/*`, `src/ui/components/` and `src/ui/theme.ts`; `src/data/caldav.ts` is
> `src/data/caldav/`. See the [README](../../README.md). Sections 4 and 5 still hold, minus Flag.

Read this first, then [`SPIKE_2_REPORT.md`](SPIKE_2_REPORT.md) (verdict, operation matrix,
Nextcloud quirks, effort estimate), [`DECISIONS.md`](DECISIONS.md) (every decision with its reason,
including the Spike 1 review) and [`src/model/CONTRACT.md`](../../src/model/CONTRACT.md) (the model's
exact semantics).

## 1. What the product is

An Apple-Reminders-style task app for **Nextcloud**, built with Expo and `@expo/ui` (SwiftUI).

**Decided for v1 (do not reopen without the user):**
- iOS only, **iOS 26 minimum**. Android is out of scope; the Android file in the repo is Spike 1's
  mock screen.
- **Online-only.** No offline queue, no local notifications.
- **Nested tasks.** Task lists are CalDAV calendars with VTODOs.
- **Deck boards are shown as lists**, read-only.
- **Interop with the Nextcloud Tasks web app is a requirement:**
  - the hierarchy is `RELATED-TO;RELTYPE=PARENT`;
  - the order is `X-APPLE-SORT-ORDER`;
  - properties the app doesn't know must survive a round trip untouched.
- **Libraries:** ical.js, tsdav (discovery and reads), plain `fetch` for CalDAV writes and Deck,
  `expo-web-browser` for Login Flow v2, `expo-secure-store` for the app password.
- **Model and data code have no UI or platform imports** (`src/model/`, `src/data/`). The Node
  integration script runs the same code against the real server.

**Verdict of Spike 2: Go with caveats.** The data layer works against the real server from the
phone. Caveats:
1. round trips with tasks *created in the web app* are not yet proven (section 7);
2. drag-to-nest needs native code (section 6);
3. the list UI needs much more polish work than the data layer.

## 2. Rules from the user that still apply

- **The GitHub repo is public.** Never commit, log, upload or screenshot:
  - the Nextcloud server URL;
  - credentials, tokens or session files (`.env.eas-simulator`, `~/.config/nc-tasks-spike/`);
  - tunnel URLs or personal data.

  Screenshots of the web app need the address bar cropped.
- **Sign-in is only via Login Flow v2.** The user approves in the browser. Never ask for the main
  password, in the app or in chat.
- **Server writes.**
  - Before creating anything on the server, say what you will create and wait for a yes.
  - Agents may only write to the **"Spike Test"** list. Reading other lists is fine; never modify
    or delete tasks outside it. The user also uses Apple Reminders on the same account.
  - The product will of course write to every list. Lifting the app's write guard (section 3) is
    a product change: plan it explicitly. Test runs against the real server must stay on the test
    list (for example a debug-only allow-list), and the user should OK the approach.
- **Ask before pushing** `spike-2` or merging to `main`. Nothing from Spike 2 has been pushed yet.
- **Sending Nextcloud credentials to Expo (CI secrets) needs the user's explicit OK.** CI uses the
  demo mode instead.
- **Use Expo's services for CI** (Expo Workflows + Expo Simulators, Starter plan). GitHub Actions
  is disabled. The user prefers the **Expo MCP** over raw CLI calls to drive simulators
  (section 5).
- **How the user tests:**
  - on their iPhone (iOS 27.2.1) through **Expo Go**, opened from Expo Go's "Development servers"
    list (same Expo account);
  - from a dev server started by the agent with `--tunnel`.

## 3. State of the code

**Branches.**
- `main` = Spike 1 plus the review and cleanup (pushed).
- `spike-2` = 5 local commits on top (**not pushed**). This handoff file is the next commit.
- Checks: 192 Jest tests in 8 suites; `tsc` and `expo lint` clean.

| Area | Files | State |
|---|---|---|
| Model (pure TS) | `src/model/` — `types`, `tree` (reparent, indent, outdent, sort orders), `flatten` (visible rows, `applyFlatMove`, `indentTargets`), `reducer`, `vtodo` (ICS codec), `due` | Solid, well tested. `CONTRACT.md` is the spec. Integer sort orders, `SORT_ORDER_STEP` = 1024, midpoints, renumbering only when there is no gap. |
| Data | `src/data/caldav.ts` (`NextcloudCalDav implements TodoStore`), `taskListController.ts`, `loginFlow.ts`, `account.ts`, `deck.ts`, `memoryStore.ts`, `demo.ts`, `config.ts` | Works on the real server. The controller is UI-agnostic (`useSyncExternalStore`): reducer, then a dirty diff, then one sequential sync worker (create `If-None-Match:*`, update `If-Match`, delete `If-Match`). On `412` it refetches, takes the server's version and shows a notice; there is no merge. |
| Platform | `src/platform/accountStorage.ts` | SecureStore key `nextcloud.account.v1`, `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`. |
| UI | `src/ui/Root.tsx`, `LoginScreen`, `HomeScreen`, `TaskListScreen`, `TaskRow`, `EditableTitle`, `DeckBoardScreen` | `@expo/ui` `NavigationStack`, not Expo Router; AGENTS.md says Expo Router, so that is a planner decision. Includes a **demo mode** ("Try with sample data") over `MemoryTodoStore`, with no server. |
| CI | `.eas/workflows/checks.yml` (jest, tsc, lint on push), `.eas/workflows/e2e-ios.yml` (fingerprint → reuse or repack the iOS Simulator build → `e2e/demo-smoke.sh` on Expo Simulators; manual-only, not run any more), `eas.json` (`preview` = simulator build) | Both workflows passed on EAS (run by hand with `eas workflow:run`). Whether pushes trigger `checks.yml` depends on the GitHub repo being linked to the Expo project, which is not verified. |
| Real-server scripts | `scripts/nc-login.ts`, `nc-setup.ts`, `nc-fixtures.ts`, `integration.ts` (`npm run nc:*`) | `nc:integration` passes 17/17: create, reorder, edit, indent, complete, conflict, delete. Credentials are in `~/.config/nc-tasks-spike/` (mode 0600, outside the repo). |

**Spike-only things the implementation must replace or remove:**
- **Write guard.** `NextcloudCalDav(account, TEST_LIST_SLUG)` throws `WriteNotAllowedError` for any
  write outside `<calendar-home>/spike-test/`. Every other list opens read-only with the notice
  "only Spike Test can be edited" (`config.ts`, `Root.tsx`, `taskListController.ts`).
- **Names.** App name "Reminders Spike", bundle id `dev.spike.remindersui`, scheme
  `remindersspike`, Login Flow User-Agent "Tasks Spike (iOS, Expo)" (this becomes the app
  password's name in Nextcloud). The product name is the user's call.
- **Developer toggles in a list's More menu:** "Drop Can Reparent" and "Edit Mode (reorder
  handles)".
- **Disabled code paths:**
  - `RowActions.contextMenu` (a long-press menu with Indent/Outdent/Flag/Delete; it blocks
    drag-to-reorder, see section 5);
  - `nestMode`, which applies the non-working custom drop modifiers from `modules/ui-extras`.
- **Dead or out-of-scope code:**
  - `src/ui/perf.ts` (unused);
  - `src/ui/universal/` and `Root.android.tsx` (Spike 1 Android);
  - `src/model/mock.ts` (500-task generator, still used by tests and the universal screen);
  - `modules/ui-extras/FrameMonitor.swift` (measurement only).

**Not built yet** (v1 needs most of it):
- a task details screen to edit notes, due date, priority and flag;
- completing recurring tasks like the web app does: a `RECURRENCE-ID` exception plus an advanced
  `DUE` (today the app refuses with a notice);
- create, rename and delete for lists;
- search;
- empty, error and offline states (`401` for a revoked app password, no network);
- the full accessibility pass;
- the app icon;
- TestFlight.

## 4. Behaviour the user asked for (keep it)

The user tested every round on the phone. These are their explicit preferences:
- **+ bubble** at the bottom right, in the list colour. It adds an empty row in edit mode. There
  is no "New Reminder" row.
- **List colour** (the calendar colour, falling back to `#007AFF`) on the heading, the + bubble
  and the filled completion circles.
- **Heading** = the list title, large, left-aligned, as the list's first row, in view when the
  list opens. Once it scrolls under the bar, the title appears inline in the bar.
- **No horizontal lines anywhere**, including the plain list's top section line (section 5 says
  how).
- **Tighter rows** than the iOS 26 default: `listRowInsets` 10 pt top and bottom, 16 pt sides.
  The user said the default gap was "a bit too big".
- **No autocapitalisation** in titles.
- **Keyboard flow** like Reminders, and the keyboard must not jitter or dip:
  - Return on a non-empty row opens a new row below; Return on an empty row ends editing;
  - Backspace on an empty row removes it and moves the cursor to the end of the row above;
  - leaving a list ends editing; the draft is saved, or discarded if blank.
- **Swipe left:** Delete (full swipe). There is no Flag (product rule).
- **Swipe right:** Indent and Outdent, with no full swipe.
  - The user first wanted these replaced by drag and drop. They asked for them back once it was
    clear that drag cannot make a *first* subtask.
  - Indent goes under the nearest *visible* sibling (`indentTargets`).
- **Home screen:** "My Lists" and "My Decks" headings (title2 bold, primary colour); list icons
  25 pt; rows grow with the icon.
- **Deck card descriptions** show up to 12 lines.
- **Completing a task:** the row stays for 1.5 s, then hides unless Show Completed is on.
- **Pull to refresh** saves pending writes, then refetches.

From the December 2026 UI round (spec `docs/superpowers/specs/2026-12-22-ui-feedback-round-design.md`):
- **One ••• menu per screen**, no separate Edit or + buttons. Home's holds New List/Group/Board/Smart
  List and Edit; while editing, Done takes its place. A list's ••• holds List Settings (and the rest);
  a board's holds only **Board Settings** and **Refresh**.
- **Settings sheets, not editors scattered over menus.** One Settings sheet per list, board or group
  (name, colour, icon), opened from the **gear** in Home's Edit mode. The gear is its own element
  beside the row, not inside the row's button. List Settings is also in the list's ••• menu and ends
  with Delete List. Board Settings holds rename and recolour, columns (rename, delete, reorder, add),
  tags, and Archive/Delete Board. Columns and tags apply at once; name and colour apply on Done.
- **No sections** in task lists. Row-count changes animate (ease-out, 0.2 s).
- **"Tags", never "Labels"**, in the UI, for task tags and Deck labels alike. The tag field is a
  combobox with recently used tags. Home has **My Tags**; a tag opens a view across lists and boards.
  Rename and delete a tag everywhere from its gear in Home's Edit mode.
- **Cards open in a details sheet** over the board (Cancel/Done, like Reminders). There is no card
  screen and no full-screen description editor. The description is read-only rich text; a tap edits
  the raw Markdown. Nothing is written until Done, and an unchanged field is never written.
- **Card rows behave like task rows:** tap the title to edit it in place; the (i) shows only on the
  row being edited, with no Done button beside it; swipe for Archive and Delete (List view). No •••
  on rows: Archive and Delete also sit in the card sheet, under the Column row, with icons.
- **A card row's leading control:** in List view a completion circle. On a board with a done column,
  checked means "in the done column": checking moves the card there, unchecking moves it to the
  column before. In Columns view a (->) to the next column, or a circle when the next column is the
  done column.
- **The empty completion circle** is systemGray2, nudged 2 pt down to centre on the title's first line.
- **Board screen:** an icon-only Jump control; page dots at the bottom, hidden while editing; board
  search like list search. No column counts and no "add column" page.
- **Keyboard:** Return never draws a newline (handled on the UI thread, section 5). The retiring field
  stays mounted until the new one has focus, and the caret is at the end before focus.

## 5. Platform knowledge that cost time (reuse it)

**`@expo/ui` 58.1.2 gaps:**
- no focus binding;
- no `draggable`/`dropDestination`/drag gesture;
- no `onKeyPress`;
- no `.transition`;
- no `sensoryFeedback`;
- no `listSectionSeparator`;
- `environment` only takes editMode, colorScheme, locale and timeZone.

**`@expo/ui` behaviours that look like bugs:**
- `Button` ignores `systemImage` unless it also has a `label`; put an `Image` child inside instead.
- `listRowInsets` sets every edge you leave out to **0**.
- Wrapping a row in `ContextMenu` silently disables `List.onMove` drag.
- `Text` testIDs don't reach the iOS accessibility tree; `Button` testIDs do.
- An outer `testID` propagates to every element inside it, so put IDs on the controls themselves.
- The recycling `List.ForEach` (the default) keys rows by slot (`index % capacity`), not by key, so
  a focused editor remounts (and the keyboard dips) when its index changes. Boards and Home pass
  `recycling={false}`.
- `List.ForEach` adds the native `onDelete` only when `onDelete` is passed (`deleteEnabled`), so swipe
  to delete appears only then.
- The `.offset` modifier is layout-neutral: it moves the drawing, not the frame (the completion
  circle's 2 pt nudge uses it).
- Toolbar items attach to **each sibling** of `Toolbar.Content` inside `<Toolbar>`: keep the screen's
  views in one container (a `ZStack`) beside it, or every item repeats once per sibling (the doubled
  "Edit Edit" / "+ +" on Home, two always-mounted sheets).

**Techniques that work:**
- **Keyboard hand-off between rows** (`TaskListScreen` and `EditableTitle`):
  - the `TextField` uses `axis="vertical"`, and a `"\n"` in `onTextChange` means Return
    (`onSubmit` resigns first responder);
  - `onTextChange` is a `'worklet'` (`src/ui/returnKey.ts`, `useReturnKey`, needs
    `react-native-worklets`, in Expo Go alongside Reanimated 4): `@expo/ui` runs it synchronously on the UI
    thread inside the native text update, so the `"\n"` is stripped (and the U+200B put back)
    before it is drawn; JS hears about it through `scheduleOnRN`. A plain JS `onTextChange` drew
    the newline and jumped back a round trip later (caret jitter). Every Return-submitting field
    (`EditableTitle`, `TagCombobox`, `FieldText`, the card title) uses it;
  - the old field stays mounted ("retiring") until the new one reports focus, with an 800 ms
    fallback;
  - the field has no `autoFocus`: an `onAppear` modifier calls `setSelection(end, end)` and then
    `focus()`, because `TextField` only applies a selection that changes after its first render
    (an `autoFocus` field shows the caret at the start for a JS round trip); the focus report
    repeats `setSelection(end, end)` as a safety net;
  - an empty field holds a zero-width space (U+200B), so Backspace on an empty row can be
    detected and the caret sits on the text line;
  - the placeholder is a single space, not empty.
- **Hiding the line a plain list draws above its first row:** `listRowSeparatorTint('clear')` on
  the rows. Inset-grouped also hides it, but it shifts the layout.
- **Title in the bar after scrolling:** `onGeometryChange` on the heading row. A module-level
  factory, created in a `useState` initializer, records the resting `y` and reports when the row
  is above it.
- **React Compiler lint** (`react-hooks/refs`, `react-hooks/immutability`) rejects reading or
  writing refs during render. Read refs only inside event handlers, and build stateful handlers
  with a module-level factory in a `useState` initializer.

**Drag and nesting:**
- `List.ForEach onMove` only reports the gap between two rows.
- Spike 1's "reparent" rule maps that gap to a parent (`applyFlatMove`): a drop between a task and
  its first subtask nests the task there; a drop next to a top-level task outdents it.
- It cannot make the first subtask of a task, or change a task's level where it already sits.
- Spike 1's native `.draggable`/`.dropDestination` modifier (`modules/ui-extras`) compiled, but
  `List`'s own reorder drag took the gesture, so the row landed as a sibling.

**Expo Go vs development build:**
- Expo Go cannot load `modules/ui-extras`, which is loaded optionally and does nothing there. Any
  native piece, such as real drag-to-nest, needs a development build.
- A development build on the **physical iPhone** needs an Apple Developer Program account (device
  registration, provisioning); EAS can manage that. Whether the user has one is unknown: ask.
- An **iOS Simulator** development build needs no Apple account. It can run on Expo Simulators and
  be viewed in the browser.

**Fast Refresh over the tunnel:**
- Expo Go turns `exp://` into plain HTTP. The `*.on.expo.app` tunnel answers that with `301` to
  HTTPS, and the Fast Refresh websocket can't follow a redirect, so live updates silently never
  arrive (full loads do).
- `exps://<host>`, or opening from Expo Go's Development servers list, worked.
- Every restart of `npx expo start --tunnel` gives a new host.
- If the phone shows stale code, check `ss -tn state established '( sport = :8081 )'` for a live
  client, then ask the user to reopen the project.

**Expo MCP, local mode** (set up, but this session never connected to it):
- `expo-mcp` is a dev dependency, and the dev server runs with `EXPO_UNSTABLE_MCP_SERVER=1`, which
  connects Metro to `mcp.expo.dev` with the Expo CLI login.
- The `expo` server (`https://mcp.expo.dev/mcp`) is registered in the local Claude Code config.
  `.claude/settings.json` also enables the `expo@claude-plugins-official` plugin, which registers
  the same server.
- It needs a one-time OAuth sign-in by the user (`/mcp`). Reconnect the MCP after starting or
  stopping Metro.
- Its tools: `simulator_start`/`get`/`list`/`stop`, plus `automation_tap`, `_type`, `_scroll`,
  `_take_screenshot` and `_find_view` (by testID or accessibility label).
- It has **no drag gesture**. For drag tests, use
  `eas simulator:exec npx agent-device@0.22.4 gesture drag …`.

**Expo Simulators** (no longer used since December 2026: the plan's cloud simulator minutes ran
out, and the owner tests on the phone through Expo Go; the notes below are kept for reference):
- Every session costs money and must be stopped explicitly; a CI job ending does not stop it.
- `--max-idle-time-minutes` is the safety net.
- `simulator:start` writes `.env.eas-simulator` (session tokens, gitignored); delete it when done.
- **Expo Go sessions are flaky right after launch.** In about 3 of 8, the JS ignored the first
  taps. `e2e/demo-smoke.sh` retries the first tap.
- Release simulator builds in CI did not show this.
- Fast Refresh to an Expo Go cloud session never worked over `exp://`; start a new session
  instead.
- **agent-device 0.22.4 tips:**
  - after a session starts, `open <bundle id> --no-snapshot` attaches without a relaunch; a
    relaunch in Expo Go brings back the dev-menu button, which covers the More menu;
  - Backspace is `press 'label="delete"'`;
  - prefix selectors are not supported.

## 6. Drag-to-nest: options for the plan

What the user wants, from Reminders:
- drop *onto* a row to make a subtask;
- while dragging, move left or right to choose the level.

This cannot be done with `@expo/ui` in Expo Go. Options:

1. **Native, in a development build (recommended).** A small SwiftUI or UIKit module through
   `@expo/ui`'s `ViewModifierRegistry` (Spike 1 showed the extension point compiles and
   registers). Don't combine `.draggable` with `List.onMove`; that is what failed. Either:
   - **drive the drag yourself:** long-press, then a drag gesture on the row; collect row frames
     with preference keys; draw an insertion line whose indent follows the finger's x, or
     highlight the target row; auto-scroll; send `{dragged, target, depth}` to JS. JS keeps the
     tree logic (`reparent`, sort orders), which is already tested.
   - **or reach the `UICollectionView` behind `List`** and use its drop intent "insert into
     destination". This is fragile against SwiftUI internals.

   Cost: about 2–4 days, plus moving daily testing from Expo Go to a development build.
2. **JS only, would work in Expo Go (unverified idea).** `react-native-gesture-handler` (pan after
   a long press) and Reanimated over the SwiftUI host. Row frames come from `onGeometryChange`;
   a ghost row and insertion line are drawn in RN; `onMove` is turned off.
   - Risks: conflicts with the SwiftUI scroll view's gestures, auto-scroll, how native it feels,
     and a lot of JS.
   - Check first that Expo Go for SDK 58 bundles both libraries.
3. **Keep what exists:** swipe Indent/Outdent plus gap-based drag. This is already usable.

## 7. Open items and questions for the user

- **Web-created fixtures and the two-way manual check** (Spike 2 deliverable, still open).
  1. The user creates these in "Spike Test" in the Nextcloud Tasks web app:
     - "Plan trip" with subtasks "Book hotel" (which has its own subtask "Compare prices") and
       "Pack bags";
     - "Pay bill" with a due date and time, high priority;
     - "Call dentist" with an all-day due date, medium priority;
     - "Water plants", recurring weekly, with a due date;
     - "Groceries" with multi-line notes;
     - "Old task", completed.
  2. Then the user switches the list to Manual sort and drags "Groceries" above "Pay bill".
  3. Run `npm run nc:fixtures` and the round-trip tests.
  4. Check edits in both directions (app → web, web → app), with screenshots of both sides (web
     address bar cropped).
  5. Fill in the report matrix's "Round-trips" column from this data.
- **"Order is not persisted" (user report, open).**
  - Evidence says reorders reach the server: the integration test passes, and the server holds
    `X-APPLE-SORT-ORDER` values only drags write.
  - The web app shows that order only in *Manual* sort, and its default sort is something else.
  - Apple Reminders keeps its own order.
  - Ask where the order looked lost.
- **Product name and bundle id** (replacing the "Spike" names).
- **Apple Developer Program account?** Needed for a development build on the phone (native
  drag-to-nest) and for TestFlight.
- **Lifting the write guard.** Agree the safety approach for test runs (section 2).
- **Pushing `spike-2` / merging to `main`.** Ask first.
- **GitHub Actions repo-wide switch.** "Disable actions" in the repo settings needs a repo admin;
  the CLI token got `403`. Branch `android-universal` still holds an old Actions workflow.
- **Expo Router vs `@expo/ui` `NavigationStack`.** AGENTS.md prescribes Expo Router; the spikes
  used `NavigationStack`.
- **Expo MCP sign-in** (`/mcp`), if agents should drive simulators through it.

## 8. Effort estimate (first one, from the Spike 2 report)

| Area | Days |
|---|---|
| Data layer to v1: all writable lists, editing details, recurring completion like the web, error states | 4–6 |
| List UI to Reminders parity: details sheet, keyboard and focus polish, empty and error states, accessibility | 8–12 |
| Drag-to-nest (native drop handler, development build) | 2–4 |
| CI on Expo Workflows + Simulators (mostly done) | 1–2 |
| Distribution (TestFlight; needs an Apple Developer account) | 1–2 |
| **Total** | **16–26** |

**Risks:**
- UI polish is where time went: one phone session produced about 20 findings.
- `@expo/ui` changes every SDK; pin it and re-check the gaps on upgrade.
- A second client (Apple Reminders) writes to the same lists, so `412` conflicts will happen in
  real use. The app does no merge, only last-server-wins with a notice.

## 9. How to run things

- **Checks:** `npx jest`, `npx tsc --noEmit`, `npx expo lint` (also `.eas/workflows/checks.yml`).
- **Dev server for the phone:** `npx expo start --go --tunnel --port 8081`. Add
  `EXPO_UNSTABLE_MCP_SERVER=1` for the Expo MCP local mode. The user opens it from Expo Go's
  Development servers list.
- **Real server:** `npm run nc:login` (Login Flow v2, user approves), then `nc:setup` (lists the
  task lists; `-- --create` creates "Spike Test" if it is missing, after the user's OK),
  `nc:integration` and `nc:fixtures`.
- **E2E in CI** (not used any more: paid simulator minutes, see section 5): `.eas/workflows/e2e-ios.yml`
  is manual-only (`workflow_dispatch`, no push trigger). It uses demo mode only, never server credentials.
- **E2E through Expo Go by hand** (not used any more: no cloud simulator sessions, see section 5):
  1. `eas simulator:start --platform ios --type agent-device --expo-go --open-url exp://<host>`
  2. `E2E_OPEN_URL=exp://<host> e2e/demo-smoke.sh host.exp.Exponent`
  3. `eas simulator:stop`
