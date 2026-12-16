# Decisions log

[Jump to v1](#v1-2026-12). The spike sections below retain their original order and context,
with later changes marked inline.

---

## Repo cleanup before Spike 2 (2026-12-15)

The user asked to delete CI that isn't useful and to remove old docs and screenshots.

| Removed | Why |
|---|---|
| `.github/workflows/ios-simulator.yml`, `scripts/ci/`, `maestro/`, `ci-uitests/` | About 50 min per push to `main` on `macos-26`. Testing on the user's iPhone through Expo Go is much faster, and Spike 2 is verified on the phone plus the Nextcloud web app. |
| `.github/workflows/android-emulator.yml` (on `main`) | Android is not in v1. The `android-universal` branch still has its own copy, left alone because it belongs to the parallel Android work. |
| `SPIKE_REPORT.md`, `docs/` (Android findings, handoff prompt, all screenshots), local `artifacts/` (378 MB of CI downloads) | Old docs and screenshots. Everything is still in git history at `3e4459c`. The findings that still matter are condensed below. |

- **Added `checks.yml`:** a Linux-only check (jest, tsc, lint), about 2 minutes. It is the cheap,
  useful part of the old iOS workflow. It must never talk to a Nextcloud server, because the repo
  is **public**. (superseded in v1: private repository, same secrecy rules)
- **Server URL and credentials:** they live only in `~/.config/nc-tasks-spike/` (mode `0700`/`0600`),
  never in the repo. `.gitignore` also ignores `.nc-credentials*`.

### Spike 1 findings still in force

Condensed from the deleted `SPIKE_REPORT.md`, plus this review.

- **Stack.** Expo SDK 58.1.3, `@expo/ui` 58.1.2 (`@expo/ui/swift-ui`), RN 0.88.2, React 19.3,
  TS 6.0, iOS deployment target 26.0.
- **Expo Go.** `expo-dev-client` is installed, so start with `npx expo start --go` (plus
  `--tunnel` for the phone; this needs an Expo login on both CLI and phone).
  `modules/ui-extras` is a no-op in Expo Go. (superseded in v1: Expo Go only, native extras and dev client removed)
- **List rendering.**
  - `List` + `List.ForEach` (with `onMove`/`onDelete`) renders a flattened pre-order row array.
  - Recycling is JS-driven: keep rows memoised with stable callbacks, or scrolling janks.
  - Key the inline editor by uid.
- **Long-press conflict.** A row `ContextMenu` takes the long-press that drag-to-reorder needs.
  Long-press = drag. Row actions live in swipe actions or the toolbar.
- **No focus binding** (`.focused`/`FocusState`).
  - The Return → next row hand-off is a JS workaround in `EditableTitle.tsx`: a vertical-axis
    `TextField` intercepts `"\n"`, and the old field stays mounted until the new one reports focus.
  - `setSelection(end, end)` on focus fixes the cursor landing after the first character.
- **Missing from Expo UI:** `draggable`/`dropDestination`, `onKeyPress`, `.transition`,
  `sensoryFeedback`.
  - The custom drop-onto-row modifier in `modules/ui-extras` compiles but **does not work**:
    `List` reorder takes the gesture.
- **`testID` is unreliable on SwiftUI `Text`.** An id on a container propagates to every child.
  Put ids on buttons.
- **Universal (Android) layer:** no swipe, context menu, reorder or toolbar, and inline editing
  loses focus. Android needs its own `jetpack-compose` screen that shares `src/model/`.

---

## Review of Spike 1 (2026-12-15)

### How it was checked

- **Locally (Linux, no Xcode):** `jest` 58/58 pass, `tsc --noEmit` clean, `expo lint` clean.
- **iOS 26 simulator:** this machine cannot run Xcode, so (like Spike 1) the simulator runs in
  GitHub Actions on `macos-26`:
  - a fresh `workflow_dispatch` run on `main@3e4459c` (run `49607233337`, see "Fresh CI run" below);
  - plus run `49594903811`, which ran on the same commit *after* the report was written. The
    report does not use it.
- **Code read:** `src/model/*`, `src/ui/*`, `modules/ui-extras/*`, `scripts/ci/*`,
  `ci-uitests/UITests/DragTests.swift`.
- **Screenshots:** every screenshot cited in the report, compared with its caption. (The
  screenshots were removed in the cleanup above and are in git history at `3e4459c`,
  `docs/screenshots/ios/`.)
- **Model vs. Nextcloud:** compared the model with the Nextcloud Tasks web app source
  (`nextcloud/tasks` master @ `73886db`, 2026-12-12): `src/models/task.js`,
  `src/store/tasks.js`, `src/store/storeHelper.js`, `src/components/TaskDragContainer.vue`.

### Confirmed

- **Model.** The pure TS model (`src/model/`) has no UI imports and does what `CONTRACT.md` says.
  The 58 tests pass.
- **No native code on the product path.** `modules/ui-extras` is loaded with
  `requireOptionalNativeModule` and becomes a no-op without the module.
- **Nested list, collapse, completion circle, add row, inline edit with the Return hand-off,
  same-parent drag reorder.** All visible in the simulator screenshots of both runs and consistent
  with the code.
- **Cursor-at-end fix.** Visible in the screenshots: `CXoffee beans` without it, `Coffee beansX`
  with it.
- **Drop-onto-row custom modifier does not work.** Confirmed: the row lands as a sibling (`10b`).
- **Full-swipe delete fired once in CI.** This happened by accident: the flow's full-width swipe
  at mid-screen removed "Reserve room" in run `49594903811`. The swipe *buttons* are still
  confirmed only on the developer's device.

### What the report got wrong or glossed over

1. **A green CI run is not evidence of anything.**
   - `run-flows.sh` always exits 0, and the XCUITest step is `continue-on-error`.
   - The XCUITests barely assert anything: `test1`, `test2b` and `test3` "pass" whether or not the
     row moved. `test3` is the drop-onto-row feature that the report itself says is broken.
   - Every iOS run so far ended with `uitests exit=65`, meaning at least one failing test.
   - The real verification was by screenshot, which is fine, but the ✓ on the Actions page means
     nothing.
2. **The app stopped running once, right after a tap started editing a title.** This happened in
   run `49594903811` (`test5_editCursorPosition`, first iteration, cursor fix toggled off):
   - the tap on "Coffee beans" was followed by "Unable to monitor event loop", then "Application
     is not running";
   - the screen recording shows the app going dark and never entering edit mode;
   - no crash log was exported.

   The report predates this run, so it couldn't mention it. It is not explained.
3. **Two screenshot captions don't match their images.**
   - `04c-return-new-sibling-focused.png` shows the *cursor bug* ("C (whole)offee beans"), because
     it was taken before the fix. Its caption doesn't say so.
   - `02a-completed-lingers.png` is captioned "filled circle". The circle in the image is empty and
     faded, half under the bottom-bar glass.
4. **The performance figures are single samples, and the next run gave different numbers.**

   | Run | Load 500 | Flatten | Commit | UI fps | Hitches per window |
   |---|---|---|---|---|---|
   | Report | — | 3.1 ms | 85 ms | — | — |
   | `49594903811` (same code) | — | 20.3 ms | 128 ms | 50–60 | up to 8 |

   The conclusion ("JS thread is not the bottleneck") still holds: JS stayed at 60 fps in both.
   The spread is large, though, so treat every number as a rough order of magnitude.
5. **Several "works" claims rest on one developer session in Expo Go with dev-mode JS.** These are
   drag-to-reparent, outdent by drag, swipe actions and the keyboard hand-off. CI never showed a
   reparent or outdent by drag: `06g` is unchanged after the drag. The report does say this, but
   the matrix still marks them "Yes".
6. **The model does not map 1:1 onto Nextcloud VTODOs**, contrary to the `types.ts` header. The
   report doesn't cover any of these:
   - **Flag ↔ priority.** (superseded in v1: no flag, preserve existing priority)
     - Nextcloud has no flag. The model treats *any* non-zero `PRIORITY` as flagged, so a low (9)
       or medium (5) priority task from Nextcloud shows a flag.
     - "Unflag" sets the priority to 0, which drops the original priority.
   - **Completion.**
     - Nextcloud counts a task as completed if `COMPLETED` is set *or* `STATUS:COMPLETED`.
       Completing writes `COMPLETED` + `PERCENT-COMPLETE:100` + `STATUS:COMPLETED`.
       Un-completing removes `COMPLETED` and `PERCENT-COMPLETE` and sets `STATUS:NEEDS-ACTION`.
     - `STATUS:CANCELLED` counts as "closed" for the cascade.
     - The model has only `completed: boolean`, so the codec has to own this mapping.
   - **Sort order.**
     - The web app never writes `X-APPLE-SORT-ORDER` when it creates a task.
     - A missing value means "seconds from 2001-01-01 to `CREATED`", or 0 without `CREATED`. That
       is about 8.2 × 10⁸ for tasks created now.
     - "Manual" is only one of the web's sort modes. The default sorts by
       pinned/completed/due/priority/start/title.
     - Web drags use ±1 steps, so gaps are often 1. The model's midpoint strategy will then often
       fall back to renumbering a whole sibling list, which means one PUT per sibling.
   - **Recurring tasks.** (superseded in v1: the web advances the master without saving an exception)
     - The current web app completes *one occurrence*: it creates a `RECURRENCE-ID` exception and
       moves `DUE` to the next date.
     - The model's `setCompleted` would complete the whole series.
   - **The reducer assumes local, free writes.**
     - Return creates an empty task, and an empty Return deletes it. Against a server that is a
       PUT and a DELETE per Return.
     - Completing or deleting a parent cascades to N writes.

   None of these are model bugs. They are mapping rules the data layer has to own.

### Open risks (carried forward)

- **The unexplained termination at edit start** (item 2). If it recurs, it would hit Spike 2's
  "edit title" path.
- **Long-press conflict.** Long-press can be either the context menu or drag, not both. This is a
  product decision, unchanged.
- **Device-only claims have not been re-verified:** swipe buttons, drag-reparent, keyboard
  hand-off, device performance.
- **CI is slow and costly, and its logs are public.** (superseded in v1: private repository and manual simulator workflow)
  - Each push to `main` runs a ~50-minute `macos-26` job, and the repo is **public**.
  - Never put server URLs or secrets into CI or into committed files or screenshots.
- **Android universal layer:** not in scope for v1, unchanged.

### Verdict: **Go with caveats**

The UI claims that matter for Spike 2 hold up in the simulator: list, nesting, inline edit, add,
same-parent reorder and completion. The caveats are about evidence quality (items 1, 3, 4 and 5)
and about Nextcloud mapping rules (item 6). The mapping rules belong in the Spike 2 codec, not in
a pre-fix, so **no fix was needed before Spike 2**. Logged for later:

- make CI fail on real failures and add assertions to the XCUITests;
- recapture or re-caption `04c` and `02a`;
- repeat the performance measurement N times and report the spread;
- decide flag vs. priority as a product question. (superseded in v1: drop both controls)

### Fresh CI run `49607233337`

Cancelled before it finished, when GitHub Actions was switched off (see "CI moves to Expo
Workflows" below). The review relies on run `49594903811` and on the screenshots of `3e4459c`.

## Spike 2 decisions (2026-12-15)

### Libraries

- **CalDAV: tsdav** (discovery, `PROPFIND`/`REPORT`, `MKCALENDAR`). Writes use plain `fetch`, so
  `If-Match`/`If-None-Match` and `412` handling are explicit and the request body is exactly the
  ICS the codec produced.
- **Not ts-caldav.** Its `updateItem` rebuilds the whole ICS from its own model, which drops
  unknown properties. It also pulls in `uuid`, `crypto` and `new URL` polyfills.
- **iCalendar: ical.js.** It parses into a component tree that keeps unknown properties and
  parameters, so the codec can change only the properties that changed.
- **Deck: plain `fetch`** against the Deck REST API v1.0. Read-only. (superseded in v1: read-write REST and OCS)
- **Login: Login Flow v2** with `expo-web-browser` (`openBrowserAsync`, an in-app Safari view).
  The app polls while the sheet is open and closes it when access is granted. Cancelling the sheet
  stops the polling. There is no password field anywhere in the app.
- **Secrets: `expo-secure-store`**, key `nextcloud.account.v1`, accessibility
  `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`. It is not in backups and not on other devices. Signing
  out revokes the app password on the server, then deletes the key.

### Data layer

- **Mapping rules live in the codec (`src/model/vtodo.ts`), not in the model.** These are the
  item 6 rules above:
  - completion writes and removes the same trio as the web app;
  - the parent is the first `RELATED-TO` with `RELTYPE=PARENT` or no `RELTYPE`, and other links
    are kept;
  - a missing `X-APPLE-SORT-ORDER` reads as the web's default (seconds from 2001-01-01 to
    `CREATED`);
  - only changed properties are rewritten, plus `LAST-MODIFIED` and `DTSTAMP`.
- **Write guard.** The client writes only below `<calendar-home>/spike-test/`. Any other URL
  throws `WriteNotAllowedError` before a request is made, and so does a write without an ETag.
  Other lists open read-only in the UI. (superseded in v1: script-only name checks, app follows permissions)
- **Sync: one sequential worker.** Create is `PUT If-None-Match: *`, update is `PUT If-Match`,
  delete is `DELETE If-Match`. Parents go before children, then deletes. (superseded in v1: workers per list coordinated by AccountStore)
- **Conflicts.** On `412` the client refetches the task, shows the server version, and tells the
  user. There is no merge: the last server state wins locally, which is the web's behaviour too. (superseded in v1: reconcile uncertain writes and merge disjoint edits)
- **Blank tasks are never sent.** A row created with Return reaches the server only once it has a
  title, so Return no longer costs a PUT plus a DELETE.
- **Completing a recurring task is refused** with a notice. The web completes one occurrence, by
  creating a `RECURRENCE-ID` exception and advancing `DUE`. Doing that right is out of scope for
  this spike. (superseded in v1: advance one occurrence on the master)
- **Platform code lives in `src/platform/`**, not `src/app/`, which AGENTS.md reserves for
  Expo Router. The spike keeps the `NavigationStack` from Spike 1 and does not add Expo Router.
- **Android keeps the Spike 1 mock screen** (`Root.android.tsx`). Android is out of scope for v1. (superseded in v1: mock removed)
- **Node scripts (`tsx`)** run the same data layer against the real server: login, setup,
  fixtures and integration. Their credentials live in `~/.config/nc-tasks-spike/` with mode
  `0600`, outside the repo.

### CI moves to Expo Workflows + Expo Simulators

The account moved to the Expo Starter plan, which includes Expo Simulators.

- **GitHub Actions is off.**
  - `.github/` is deleted, and the remaining workflow is disabled on GitHub
    (`disabled_manually`).
  - The repo-wide switch (Settings → Actions → "Disable actions") needs a repo admin. The CLI
    token got `403`. Branch `android-universal` still holds `android-emulator.yml` until that
    switch is flipped.
- **`.eas/workflows/checks.yml`:** jest, tsc and lint on every push, on a Linux worker.
- **`.eas/workflows/e2e-ios.yml`:** (superseded in v1: manual trigger during the build)
  - runs `e2e/demo-smoke.sh` on an Expo Simulators iOS session, on pushes and PRs to `main`, or
    by hand with `eas workflow:run`;
  - reuses the native build while the fingerprint is unchanged and `repack`s the current JS
    into it;
  - always stops the session (`trap … EXIT`, max 20 min, idle 5 min);
  - uploads the screenshots as workflow artifacts.
- **`eas.json` `preview` profile = iOS Simulator build.** It needs no Apple credentials, and the
  same build opens in a browser from expo.dev (Expo Simulators). A build for the physical iPhone
  would need an Apple Developer account and device registration. For now, the iPhone uses Expo
  Go.
- **No EAS Update yet.** Updates need `expo-updates` in a build. Expo Go is not an update target
  in the current docs. Add it once a device build exists.
- **CI never sees Nextcloud credentials.**
  - The E2E test runs against a **demo mode** ("Try with sample data" on the sign-in screen): an
    in-memory store that implements the same `TodoStore` interface, with ETags and `412` like
    the server, seeded through the real codec.
  - Its screenshots therefore hold no server URL and no personal data, which matters in a public
    repo.
  - The real-server checks stay local: `npm run nc:integration` plus the manual check on the
    phone.
- **agent-device is pinned (`0.22.4`).** The script drives the app with
  `eas simulator:exec agent-device …` and uses button IDs (`check-<uid>`) and accessibility
  labels. `Text` testIDs do not reach the iOS accessibility tree.

### Found by running the demo on Expo Simulators (fixed)

The cloud simulator runs in US Pacific time and at a different tap precision than a finger. That
surfaced these bugs:

- **All-day due dates showed one day early west of UTC.** `new Date("2026-12-16")` is UTC
  midnight. Fixed in `src/model/due.ts` and tested in three time zones.
- **Every due date was red.** Now a due date is red only when overdue, and timed due dates show
  the time.
- **"New Reminder" reacted only on its label**, not on the whole row. This is how a borderless
  SwiftUI button behaves. The row is now full width.
- **VoiceOver read the completion button as "Circle"** and the chevron as "Forward". They now
  read "Complete “…”" and "Hide subtasks of “…”".
- **The status bar counted a blank draft row as a task.**

### UI decisions from the phone test (Expo Go on the user's iPhone)

Each item is a user finding and what was done about it.

- **Adding a task is a + bubble, bottom right**, not a "New Reminder" row. It is a
  `glassProminent` circle button in the list colour (`testID="add-task"`, VoiceOver "New
  Reminder"). A tap adds one empty row at the end and puts the cursor in it. If a row is being
  edited, editing hands over to the new row, so the keyboard stays up.
- **The list colour** (the calendar's colour; `#007AFF` if it has none) is used for the heading,
  the + bubble and the filled completion circles.
- **The list title is a left-aligned heading** in the list's first row. It is in view when the
  list opens. Once it scrolls out from under the bar, the title appears inline in the navigation
  bar (`onGeometryChange` on the heading).
  - The toolbar's `largeTitle` placement was dropped: with the Alert and the bubble around the
    `List`, it never appeared.
- **No separators anywhere**: task rows, the heading, home rows and Deck cards all use
  `listRowSeparator('hidden')`.
  - A plain `List` also draws a line above its first row: the section separator, which
    `listRowSeparator` does not touch. `@expo/ui` has no `listSectionSeparator`.
    `listRowSeparatorTint('clear')` on the rows hides it, so the list stays `plain`.
  - Compared on the cloud simulator and on the phone: inset-grouped also hides the line, but it
    moves the content about 35 pt down and 16 pt right; grouped, inset and zero section margins
    all still showed it.
- **Tighter rows.** iOS 26's default list row insets make a one-line row about 60 pt tall. Rows
  use `listRowInsets` (10 pt top and bottom, 16 pt left and right), and the heading uses the
  same side inset so they line up.
- **Home screen:**
  - the section headings are "My Lists" and "My Decks", in primary colour, title2 bold;
  - the list icons are 25% larger (25 pt), and the rows grow with them.
- **Deck card descriptions show up to 12 lines** instead of one. (superseded in v1: two lines on rows, full description in details)
- **No autocapitalisation** in task titles (`textInputAutocapitalization('never')`). An earlier
  first-letter capitalisation was removed.
- **Editing keeps the keyboard up between rows.**
  - Return on a non-empty row opens a new row below. Return on an empty row ends editing.
  - **Backspace on an empty row** removes it and moves the cursor to the end of the row above.
    With no row above, it ends editing.
  - To make Backspace detectable, an empty title field holds a zero-width space (U+200B). It is
    stripped from every value read. The placeholder is a single space, so the caret sits on the
    text line from the start.
  - These fixed "cursor on the wrong line", "Backspace does nothing", the keyboard dip on
    Backspace and on +, and the cursor jumping down before an emptied row went away. The row
    being removed is marked retiring, so it never takes focus back.
- **Leaving a list ends editing.** The draft is saved, or discarded if it is blank. A list never
  reopens in edit mode.
- **Swipe actions.**
  - Trailing: Delete (full swipe) and Flag. (superseded in v1: Flag removed)
  - Leading (swipe right, like Reminders): **Indent** and **Outdent**. They were removed in
    favour of drag and drop, then **added back** once it was clear that drag cannot make the
    first subtask of a task (next item).
  - Indent puts the row last under its nearest *visible* sibling above (`indentTargets` in
    `src/model/flatten.ts`), so it never goes under a hidden completed task and vanish; a
    collapsed target expands. Indent shows only where such a sibling exists, and Outdent only on
    subtasks. No full swipe on this side, so a long swipe cannot re-nest a task by accident.
- **Drag-to-nest is deferred to a development build.**
  - `@expo/ui` has no drop target modifier. `List.ForEach onMove` reports only the gap between two
    rows.
  - Spike 1's rule is unchanged and still on ("Drop Can Reparent"): a drop between a task and its
    first subtask nests the dragged task there, and a drop next to a top-level task outdents it
    (tests in `src/data/__tests__/demo.test.ts`). It cannot make the *first* subtask of a task or
    change a task's level in place, which is why it looked like "no subtask support" in a flat
    list.
  - "Drop onto a row → becomes its subtask" needs a native drop handler (`modules/ui-extras`).
    Expo Go cannot load it.
  - This is Spike 3. The data layer already writes the parent change: `indent` is tested in the
    integration script.
- **"Order is not persisted" — open.** Reorders do reach the server:
  - the integration script's reorder step passes;
  - drags in the demo persist;
  - the server holds `X-APPLE-SORT-ORDER` values that only drags write (512, 768, in the
    fixtures).

  The Nextcloud Tasks web app shows this order only in its *Manual* sort mode, and its default
  is another mode. Apple Reminders keeps its own order. To be checked with the user: where the
  order looked lost. (superseded in v1: web sort mode explained the apparent loss)

### Testing notes

- **Real-server fixtures:** `src/model/__tests__/fixtures/nextcloud/` holds 8 resources fetched
  from "Spike Test" (`npm run nc:fixtures`).
  - 7 were written by this app. 1 was rewritten by Apple Reminders on iOS 27.2.1: its own
    `PRODID` and `CALSCALE`; `UID` and `X-APPLE-SORT-ORDER` kept.
  - All round-trip unchanged through the codec. They hold no personal data.
  - Tasks created in the Nextcloud web app are still to come.
- **Expo Go on a cloud simulator is flaky right after launch.** In 3 of about 8 sessions, the JS
  did not react to taps on the first screen, even though the same code passed in other sessions.
  `e2e/demo-smoke.sh` retries the first tap (`tap_until`).
  - CI runs the release simulator build, not Expo Go, so this should not affect it. Expo Go
    sessions are for quick checks only.
- **Fast Refresh over the tunnel.** Live updates did not reach Expo Go on the phone or on the
  cloud simulator for a while, although full loads showed new code.
  - Expo Go turns an `exp://` link into plain HTTP. The tunnel (`*.on.expo.app`) answers plain
    HTTP with `301` to HTTPS. Normal requests follow it; the Fast Refresh websocket (`/hot`)
    cannot follow a redirect, so it never connects. Over HTTPS the upgrade works (`101`).
  - Opening the project with `exps://<tunnel host>`, or from Expo Go's "Development servers"
    list (signed in with the same Expo account), worked on the phone after a Metro restart.
  - A restart of `npx expo start --tunnel` gives a new tunnel host.
- **Expo MCP, local mode.** `expo-mcp` is a dev dependency, and Metro runs with
  `EXPO_UNSTABLE_MCP_SERVER=1`, which connects it to `mcp.expo.dev` with the Expo CLI login. The
  `expo` MCP server (`https://mcp.expo.dev/mcp`) is registered in the local Claude Code config,
  not in the repo; it needs a one-time OAuth sign-in (`/mcp`). Its simulator tools tap, type,
  scroll and take screenshots, but have no drag gesture, so drag tests still use agent-device.

## v1 (2026-12)

The product scope records the user's choices. The remaining sections explain the design and review decisions behind them. See the [Nextcloud API reference](../nextcloud-api.md) for versioned sources and write checks.

### Product scope

- Use Forgor, the `forgor` scheme, the bundle identifier in `app.json` and the “Forgor (iOS)” Login Flow identity so grants and app links are recognisable.
- Target iOS 26+ in Expo Go so the app runs without a custom native build or Apple developer account.
- Keep the Reminders workflow with due date and optional time, leaving location, alerts and notifications outside this release to keep scheduling simple.
- Drop flag and priority from the model and UI because mapping every nonzero priority to a flag loses information on edit.
- Support read-write Deck with comments, labels and archive so a board is usable end to end. Defer assignees, attachments and browsing archives to limit scope.
- Include dated open cards in Today and Scheduled so deadlines share one view. Keep All, Completed, search, tags and custom lists reminder-specific.
- Keep groups, sections and custom smart lists on-device because Nextcloud Tasks has no equivalent storage for them.
- **Deferred** — Native drop-to-nest and cross-column drag need a development build. Sharing management, reminder images, templates, print, custom app icon and TestFlight are outside v1.

### Data and CalDAV

- Keep model and data platform-free so Node integration tests exercise the app's codec, controllers and transport.
- Share discovery and transport between collection and object clients so list CRUD and task sync use the same account boundary.
- Discover VTODO-capable calendars, including mixed ones, and skip generated calendars to avoid duplicating Deck cards.
- Restrict collection writes to direct children of the discovered home and inspect each DAV property result because a 207 can hide failures.
- Read six- and eight-digit colours and write opaque alpha because the server stores it verbatim and Tasks ignores alpha.
- Order lists by `calendar-order` then name and tasks by `X-APPLE-SORT-ORDER` because both survive sync. The web app's Manual sort reveals drag order.
- Patch only changed VTODO fields with ical.js so `PRIORITY`, unknown properties, other relationships and existing exceptions survive.
- Write hierarchy as `RELATED-TO;RELTYPE=PARENT` and break cycles only while traversing to display malformed trees without rewriting foreign data.
- Keep tags in escaped `CATEGORIES` and links in `URL` so clients can edit them separately from plain-text notes.
- Write dates as DATE and timed edits as UTC. Prefer embedded zones, then IANA, then floating time so unfamiliar resources remain readable.
- Convert both endpoints when toggling all-day and keep their span on recurrence advances to preserve scheduling intent.
- Retain raw RRULE text alongside presets because parsing drops explicit defaults and the form cannot represent every rule.
- Advance only the directly completed series, decrement COUNT and close the final occurrence so finished series do not remain open. Cascaded children close normally.
- Keep a single master because Tasks 0.18.1 constructs an exception but never persists it. Skip exception-only resources to avoid editing another client's instance.
- Load all lists for counts and reuse successful pre-load ctags so unchanged lists can skip REPORT. Refresh lists without a ctag every time.
- Preserve the edit base across refresh and reconcile uncertain PUTs by reading back fields so a lost response does not trigger a blind overwrite.
- Recheck permissions and roll back refused edits to confirmed state so a newly read-only calendar cannot keep accepting writes.
- Lock both lists, preflight collisions and MOVE parent first with `Overwrite: F` so identity and links survive without overwriting a destination task.
- Reconcile both snapshots on partial transfer and credit destination UIDs before cleanup so retry resumes remaining work without pretending MOVE is atomic.
- **Parked** — Only title edits survive the rare missing GET race after an untagged PUT. Corrupt move records stop transfer before any request to avoid guessing.
- W8F limits recovery to proof of our own uncertain write. After 412, only a matching UID and parsed payload allow pending edits to continue on a fresh base. Otherwise the server wins with a notice. A general three-way merge could overwrite someone else's edit.
- F3 treats HTTP and OCS 401 as expiry. Never replay a captured request body. Same-account renewal keeps the mounted UI and lets controllers resume from current state, including fresh Deck reads. Confirmed discard stops sends immediately.
- Keep unsaved work visible even when access changes. Count blocked edits, offer Discard for unavailable lists and Copy for stranded comments. Drafts remain in memory only.

### Deck

- Request board details for label definitions and use the same client over a simulated server in demo so tests expose incomplete PUTs.
- Read a fresh card before full PUT and compare against the edit base because Deck 1.19.3 wipes omitted fields and lacks conditional updates.
- **Known gap** — Another writer can still win between GET and PUT. Warn on detected differences because timestamps alone have one-second precision.
- Serialize board changes, flush before refresh and discard stale responses so deleted cards and earlier titles cannot reappear.
- Prefer OCS reorder and fall back on 404/405 with the destination in the REST path and body because 1.19.3 ignores the body stack ID there.
- Re-read after moves and label changes because reorder responses are incomplete, done columns can change completion and repeated assignment duplicates labels.
- Send UTC because Deck drops offsets. **Known gap** — Local 23:59 represents date-only, so that exact time is ambiguous and travel can reveal a time.
- Regroup upcoming cards locally and apply the same assignment filter on fallback because server day boundaries can differ from the phone's.
- Keep strict FIFO per board so a move precedes a later column deletion. Refresh after an edit or completion 404, retry once if still listed, then drop only that operation with a notice so later writes can proceed.
- Display comments oldest first. Never auto-resend a failed POST. Keep the draft and warn on a new matching own comment after a transport failure. Timestamps cannot prove authorship or delivery.

### Local storage

- Keep Login Flow v2 authorization in device-only SecureStore so the app never needs a main password.
- Inject account-prefixed SQLite key-value storage from the platform layer so one database isolates accounts while demo uses disposable memory.
- Keep metadata and unfinished moves across sign-out for same-account recovery. SQLite avoids the earlier Keychain size risk on large subtrees.
- Use `{urn:forgor}list-icon` with a local fallback because DAV dead properties need a neutral namespace and some servers may refuse them.
- Save sections and list-scoped UID membership together and serialize edits with cleanup because UIDs can recur across calendars and partial saves misgroup tasks.
- Forget deleted lists' local settings and group links but retain smart filter selections so a missing list never broadens a query to every list.
- Remember board view and stack ID per board because a column's position changes on reorder.

### UI and navigation

- Use SwiftUI NavigationStack in Root with shared controllers so Home, smart results and details edit the same objects without Expo Router.
- Share the floating plus, list colour, scrolling heading, compact rows and hidden separators across screens to follow the phone-tested layout.
- Keep autocapitalisation off and retain the old field through focus handoff so Return and empty Backspace work without keyboard flicker.
- P10 uses the last known title before Return, +, Backspace, switching rows or timeout retires a draft. Check the JS mirror, captured text, last blur and available native text. Commit nonblank text even during pending focus, discard only blanks and fall back to JS if the native read fails. A late blur can finish the rename.
- Reserve long press for manual drag and keep Indent and Outdent on swipes because a context menu consumes the drag gesture.
- Remember a newly created calendar through icon retries to avoid creating a duplicate after a partial save.
- Reorder groups locally and lists within siblings using calendar order so moving a group avoids rewriting every list.
- Stage details until Done or a subtask hop so Cancel discards only the current draft. Clearing Due also clears Repeat to avoid hidden rules.
- Remove date phrases only on chip acceptance and reject any match containing a yearless numeric date (`3/4`, `3.4`) or bare clock (`14:30`) because false matches remove title text. Keep word dates and explicit cues such as “tomorrow 5pm” and “at 14:30”.
- Drag only within manual sections and hold a new row beside its anchor during editing so sorting cannot move the active field.
- Select visible rows, operate on subtree roots for complete, move and delete, and apply dates and tags individually to avoid duplicate work.
- Clear only eligible completed tasks, reparent survivors first and skip read-only lists so clearing a parent never silently removes open children.
- Recheck descendant identities on smart-result delete confirmation because hidden children can change even when their count stays constant.
- Group Today by earlier days, all-day, morning, afternoon and tonight so earlier times today stay in context with overdue styling.
- Default quick add to the first writable list and today in Today or Scheduled because there is no preferred-list setting. Keep empty writable All headers for targeted adds.
- Search in place on Home using all words and tag-only `#` terms to retain keyboard focus. Open details by default and offer Edit Titles for inline changes.
- Default Deck to List with swipes. Use a paged TabView with Jump and per-card menus in Columns because paging wins the horizontal swipe gesture.
- **Parked** — Expo Go does not forward calendar tint. Menus raising the keyboard also reproduced in Photos on the simulator, so confirm on device.
- **Known polish gaps** — Check board heading hairlines, initial order of newly created lists and development-only DOM view warnings on device.

### Rich text

- Use TipTap v3 in an Expo DOM component hosted by RNHostView because Deck stores Markdown and Expo Go supports the web editor.
- Keep board previews plain and limited to two lines in both board views (superseding the 12-line cap) and show the full formatted description in details so long content stays accessible.
- Pin TipTap and marked together and test headless round trips because unsupported syntax can silently change. Offer Markdown source automatically on risky input.
- Push a full-screen editor, freeze the initial document and save only real edits so viewing alone never reformats Markdown.
- Flush before exit and retain failed saves for Resume Draft because the DOM bridge can deliver changes after a navigation action.

### Testing and process

- Keep the private repo free of account data and run leak checks before pushing because diffs, filenames and commit messages can disclose secrets.
- Resolve test names afresh and validate canonical targets before each write because a renamed list or moved card can escape a cached guard.
- Restrict live scripts to Spike Test resources and clean up temporary objects so integration checks leave unrelated data untouched.
- Check raw ICS and a second read, including a non-UTC run, because client round trips alone can mask wire-format mistakes.
- **Pending** — Use source-modelled web fixtures until web-created samples arrive. Check recurrence end dates, final badges and escaped comma tags in Tasks.
- Round-trip demo seeds through the production codec and use demo alone for CI and visual tests so checks require no private account.
- Keep simulator E2E manual during the build and lock sessions one at a time because overlapping Expo Go sessions interfered.
- Parallelize independent worktrees, start dependent work early when interfaces settle and rebase and rerun checks before merge to contain conflicts.
- Limit network-capable workers to two and keep sandbox work offline to stay within budget. A connected reviewer handles live checks and approved merges.
- Use cross-review, combine scoped rechecks with merge and bundle small CI changes with cleanup to spend review time on behavioural risks.
- Validate research through live probes and consuming implementations, split final review at the finished data layer and consolidate report decisions once to avoid duplicate reviews and edit conflicts.
- Prioritize stuck locks and lost edits over rare reporting discrepancies so bounded fix rounds leave explicit, reviewable gaps.

- Split correctness review at `2fc11e5`. W8a covered the finished data layer and the final pass covers subsequent diffs. W8b assessed maintainability separately. Land small cleanups and timezone tests now and defer larger changes to the [refactor backlog](../../HANDOFF.md#refactor-backlog) to avoid disrupting tested flows.
