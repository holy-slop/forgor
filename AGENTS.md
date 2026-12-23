Forgor v1 targets iOS 26+ in Expo Go with Expo SDK 58 and SwiftUI through `@expo/ui`. See [README.md](README.md) for the layout, architecture, scripts and CI, [docs/nextcloud-api.md](docs/nextcloud-api.md) for wire formats and [src/model/CONTRACT.md](src/model/CONTRACT.md) for the model's exact semantics.


## Expo has changed — do not trust your training data

Expo ships breaking changes every SDK release. APIs you remember are likely renamed, moved, or removed. Before writing any code that touches an Expo, EAS, or React Native API:

1. Read the major version of the `expo` package in `package.json`.
2. Fetch the matching versioned docs: `https://docs.expo.dev/versions/v<major>.0.0/`
3. For anything else, fetch https://docs.expo.dev/llms.txt — an index of all Expo docs with corrections to common LLM misconceptions. Follow its links to the specific page you need; never answer from memory.

## Commands

Use `bunx` instead of `npx` if the project uses bun (`bun.lock` present).

```bash
npx expo install <package>  # ALWAYS use instead of npm/yarn/pnpm/bun add — resolves SDK-compatible versions
npx expo start --go              # start the dev server
npx expo lint               # lint
npx tsc --noEmit            # typecheck
npx expo-doctor             # diagnose dependency and config issues
npx expo install --fix      # fix incompatible package versions
```

Run lint and typecheck before declaring any task done.

## Navigation

- **Decided: navigation is `@expo/ui`'s `NavigationStack`** (`@expo/ui/swift-ui`: `NavigationStack`, `NavigationLink`, `NavigationDestination`), not Expo Router. Do not add Expo Router or create `src/app/`.
- The stack lives in `src/Root.tsx`: Home opens lists (`tasks:`), smart results (`smart:`) and boards (`deck:`). Boards and smart results open a card in a details sheet (`CardDetailsSheet`) over the current screen; there is no `card:` or `description` route. Search stays on Home.
- Docs: https://docs.expo.dev/versions/v58.0.0/sdk/ui/swift-ui/navigationstack/

## Expo Go and CI

Keep native configuration in `app.json` and config plugins. Never hand-edit generated native projects. Stay within Expo Go's bundled native capabilities. See [CI](README.md#ci) for EAS Workflows. Use `npx eas-cli@latest <command>` for EAS CLI.
For editor checks start Metro from a checkout containing the dependencies. An external `node_modules` symlink can break development loading of Expo DOM components even when Jest passes.

## Project rules (Forgor)

Forgor is an Apple-Reminders-style iOS app for Nextcloud (CalDAV task lists + Deck). It runs in **Expo Go**: no custom native code. See `README.md` for the layout and how to run things.

- **Layout.** `src/model/` (pure task model and VTODO codec), `src/data/` (Nextcloud clients, account runtime and store, list and board controllers, local metadata and demo stores), `src/platform/` (Keychain, SQLite and link opening), `src/features/<area>/` (auth, Home, tasks, smart views and Deck including the TipTap DOM editor), `src/ui/` (shared theme and components), `src/Root.tsx`. Tests sit next to their modules in `__tests__/`.
- **Purity.** `src/model/` and `src/data/` have **no UI or platform imports** (no React, React Native, `@expo/ui`, `expo-*`): the Node scripts in `scripts/` run them against the real server, so the integration checks exercise the app's own codec, controllers and transport. Platform code goes in `src/platform/`.
- **TDD for `src/model/` and `src/data/`:** write the failing test first.
- **Product rules:** no flag and no priority (the codec leaves an existing `PRIORITY` untouched; mapping every nonzero priority to a flag lost information on edit); interop with the Nextcloud Tasks web app (`RELATED-TO;RELTYPE=PARENT`, `X-APPLE-SORT-ORDER`, unknown properties survive round trips). Groups, custom smart lists and view preferences stay on the device because Nextcloud has nowhere to store them.
- **Secrets.** Never put the Nextcloud server URL/host, credentials, tokens, tunnel URLs or personal data in commits, logs, reports, screenshots or CI. Crop the address bar from screenshots of the web apps. Credentials live only in `~/.config/nc-tasks-spike/`. Run `scripts/leak-check.sh` before every `git push`: diffs, file names and commit messages can all disclose secrets. Never send Nextcloud credentials to Expo/EAS/CI.
- **Sign-in** is only via Nextcloud Login Flow v2; never ask for or handle a main password.
- **Server writes** only from `scripts/` and only through `scripts/lib/testScope.ts` for CalDAV and `scripts/lib/deckScope.ts` for Deck. Allowed targets include only the list "Spike Test", a Deck board "Spike Test", and throwaway lists/boards/columns whose name starts with "Spike Test" (deleted again by the script). Everything else on the server is read-only for agents. The app itself has no write guard, so never sign the app in to the real server. See [Live scripts](#live-scripts).
- **Testing the app:** use demo mode ("Try with sample data") only. **Never start EAS cloud simulator sessions** (`eas simulator:*`): the plan's simulator minutes are used up. There are no automated device tests; unit tests cover the UI through the testIDs in `src/`, and the owner tests on the phone through Expo Go.
- **Checks before you report done:** `npx jest`, `npx tsc --noEmit`, `npx expo lint`.
- **Before UI work** read [UI preferences](#ui-preferences-the-owners), [SwiftUI List rows](#swiftui-list-rows) and [`@expo/ui` quirks](#expoui-quirks) below.

## Rules that are easy to break

- **Dates.** Never parse a `YYYY-MM-DD` with `new Date(...)`: that is UTC midnight and shows all-day dates a day early west of UTC. Use the helpers in `src/model/due.ts`. Test date logic in more than one time zone.
- **Blank tasks are never sent.** A row made with Return reaches the server only once it has a title, so Return does not cost a PUT plus a DELETE.
- **Drafts and inline titles.** The last known title wins when Return, +, Backspace, switching rows or the timeout retires a field: check the JS mirror, the captured text, the last blur and the native text. Commit nonblank text even while focus is pending, discard only blanks, fall back to JS if the native read fails.
- **Details sheets stage edits** until Done (or a subtask hop), so Cancel discards only the current draft. An unchanged field is never written. Clearing Due also clears Repeat so no hidden rule remains.
- **Date suggestions** remove the phrase from the title only when the chip is accepted. Reject any match containing a yearless numeric date (`3/4`, `3.4`) or a bare clock (`14:30`); keep word dates and explicit cues ("tomorrow 5pm", "at 14:30").
- **Sorting and the active field.** Drag only within manual order, and hold a new row beside its anchor while it is edited, so sorting never moves the field being typed in.
- **Multi-select** acts on subtree roots for complete, move and delete, and applies dates and tags per task. Smart-result delete rechecks descendant identities on confirmation (hidden children can change while their count stays the same).
- **Completed → Clear** deletes only eligible completed tasks, reparents surviving open children first and skips read-only lists, so clearing a parent never removes open children.
- **Local metadata.** Deleting a list forgets its local settings and group links, but smart-list filters keep the missing list's selection, so a missing list never widens a query to every list. A new list's calendar is remembered through icon retries so a partial save never creates a duplicate.
- **Rich text.** Descriptions are shown read-only through TipTap and edited as raw Markdown; nothing serialises Markdown from the editor. Pin the TipTap packages and `marked` together and keep the headless render tests (`deck/editor/__tests__/render.test.ts`): a bump can silently change how supported syntax renders. Viewing a description must never write it, even with trailing whitespace or CRLF; it is written only after a real edit.

## Live scripts

The `npm run nc:*` scripts write to the real account. They are run privately by the owner, or with the owner's explicit OK for each run.

1. Configuration and credentials live only in `~/.config/nc-tasks-spike/` (`config.json` holds the `server` field). `npm run nc:login` uses Login Flow v2, approved in the browser. Never collect a main password.
2. **Spike Test** and that name prefix are reserved for disposable objects. `npm run nc:setup -- --create` creates the standing task list. The owner supplies a separate Deck board named exactly **Spike Test**. Stop on ambiguous targets or guard failures.
3. The guards resolve target names afresh and validate the canonical target before every write: a renamed list or moved card could escape a cached check.
4. `scripts/lib/testScope.ts` guards CalDAV: `nc:integration` (task round trips and conflicts) and `nc:lists-integration` (temporary lists and subtree moves; the lists are deleted permanently).
5. `scripts/lib/deckScope.ts` guards `nc:deck-integration`. It reuses the standing board and cleans up created columns, cards, labels and comments. Deck keeps soft-deleted objects until its cron purges them; check cleanup after an interruption. Leave everything outside the test scope untouched.
6. `nc:fixtures` reads the standing list and deletes and repopulates `src/model/__tests__/fixtures/nextcloud/`. Use it only with verified synthetic content and a clean fixture directory. Its checks cannot detect all private data: review the raw files privately before staging.
7. Integration checks read the raw ICS and do a second read, including a run in a non-UTC zone: client round trips alone can hide wire-format mistakes.

## UI preferences (the owner's)

The owner tests every round on the phone. Keep these unless the owner changes them.

**Lists and rows**
- **+ bubble** bottom right in the list colour; it adds an empty row in edit mode. No "New Reminder" row.
- **List colour** (the calendar colour, else `#007AFF`) on the heading, the + bubble and the filled completion circles.
- **Heading** = the list title, large, left-aligned, as the list's first row, in view when the list opens; once it scrolls under the bar the title appears inline in the bar.
- **No horizontal lines anywhere**, including the plain list's top section line (see quirks).
- **Tighter rows:** `listRowInsets` 10 pt top and bottom, 16 pt sides.
- **No sections** in task lists. Row-count changes animate (ease-out, 0.2 s).
- **No autocapitalisation** in titles.
- **The empty completion circle** is systemGray2, nudged 2 pt down to centre on the title's first line.
- **Completing a task:** the row stays 1.5 s, then hides unless Show Completed is on.
- **Swipe left:** Delete (full swipe). No Flag. **Swipe right:** Indent and Outdent, no full swipe. Indent goes under the nearest *visible* sibling (`indentTargets`), because drag cannot make a first subtask.
- **Pull to refresh** saves pending writes, then refetches.

**Keyboard**
- Like Reminders, without jitter or dips: Return on a non-empty row opens a new row below; Return on an empty row ends editing; Backspace on an empty row removes it and puts the caret at the end of the row above; leaving a list ends editing (the draft is saved, or discarded if blank). A list never reopens in edit mode.
- Return never draws a newline (handled on the UI thread, see quirks). The retiring field stays mounted until the new one has focus, and the caret is at the end before focus.

**Menus and settings**
- **One ••• menu per screen**, no separate Edit or + buttons. Home's holds New List/Group/Board/Smart List and Edit; while editing, Done takes its place. A list's ••• holds List Settings (and the rest); a board's holds only **Board Settings** and **Refresh**.
- **Settings sheets**, not editors scattered over menus: one per list, board or group (name, colour, icon), opened from the **gear** in Home's Edit mode. The gear is its own element beside the row, not inside the row's button. List Settings is also in the list's ••• and ends with Delete List. Board Settings holds rename and recolour, columns (rename, delete, reorder, add), tags, and Archive/Delete Board. Columns and tags apply at once; name and colour apply on Done.

**Home and tags**
- Section headings "My Lists", "My Decks" and "My Tags" (title2 bold, primary colour); list icons 25 pt, rows grow with the icon.
- **Date and Time rows** (tasks and cards): the value as a blue subtitle; tapping the row collapses or expands the calendar or wheel; the quick pills (Today, Tomorrow, This Weekend, Next Week) sit in one row that scrolls sideways rather than wrapping.
- **Tag combobox:** focused and empty it lists up to 5 recently used tags (a per-account list of 10 in local metadata, falling back to the most used); typing filters all tags case-insensitively; Return on a new name creates it (for a Deck label it opens the New Tag page with the name filled in, since a label needs a colour).
- **"Tags", never "Labels"**, in the UI, for task tags and Deck labels alike. The tag field is a combobox with recently used tags. A tag opens a view across lists and boards. Rename and delete a tag everywhere from its gear in Home's Edit mode.

**Deck**
- **Cards open in a details sheet** over the board (Cancel/Done, like Reminders). No card screen and no full-screen description editor. The description shows as read-only rich text; a tap edits the raw Markdown. Nothing is written until Done.
- **Card rows behave like task rows:** tap the title to edit in place; the (i) shows only on the row being edited, with no Done button beside it; swipe for Archive and Delete (List view). No ••• on rows: Archive and Delete also sit in the card sheet under the Column row, with icons.
- **Leading control:** in List view a completion circle. On a board with a done column, checked means "in the done column": checking moves the card there, unchecking moves it to the column before. In Columns view a (->) to the next column, or a circle when the next column is the done column.
- **Card previews** are plain text, at most two lines, in both views; the full description is in the sheet.
- **Card sheet details:** comments are not part of the draft (Send posts at once); Archive and Delete act at once after their alert and close the sheet without applying the draft; Done applies changed fields first, then the column move. The sheet's own completion circle (in the title row) shows only on boards without a done column.
- **Board screen:** List view by default; Columns is a paged view with an icon-only Jump control and page dots at the bottom, hidden while editing; board search works like list search. No column counts and no "add column" page.

## SwiftUI List rows

- Give every `Button` in a multi-button List row `buttonStyle('borderless')` or `buttonStyle('plain')`. With automatic styling one tap can fire every button in the row, including Discard.
- Keep destructive actions limited to their labels even when shown alone.
- `src/__tests__/buttonRows.test.ts` is only a narrow same-file syntax guard; it misses composed, mapped or aliased buttons. Audit the rendered row and have each tap checked on the iPhone: Show/Copy must never discard, Move Results/Retry Move must never dismiss, Retry must never revert.
- A borderless button reacts only on its label: make a row-wide button full width.

## Recovery rules

- A vanished list leaves Home counts and smart results. Retire its active editor even if the list returns before blur. Keep each typed title separately for Copy or Discard on the list and Home. Never enqueue those texts. Expiry counts them separately from changes to sync. Switching accounts with pending work requires discard confirmation.
- Show failures as banners and queue one-time notices separately. A permanent refusal lets other tasks proceed. Retry the write explicitly or revert only the unchanged rejected revision (Discard for a new reminder). Offline, authentication, timeout, rate-limit and server failures can resume. Handle 412 as a conflict.
- Permissions are rechecked; a refused edit rolls back to the confirmed state, so a newly read-only calendar cannot keep accepting writes.
- Completed → Clear verifies surviving children before deleting parents. Confirmed missing cards refresh the due feed. A transient read failure leaves the row visible.
- Keep one comment send in flight per card. Clear only the submitted draft revision. Authentication rejection can resume after renewal. Uncertain delivery requires manual review before resending.
- Wire-level policy (412, lost responses, Deck 404s, 401): [Client recovery policy](docs/nextcloud-api.md#client-recovery-policy).

## `@expo/ui` quirks

Checked on `@expo/ui` 58.1.x. Re-check on every SDK upgrade.

**Missing:** focus binding (`.focused`/`FocusState`), `draggable`/`dropDestination`/drag gestures, `onKeyPress`, `.transition`, `sensoryFeedback`, `listSectionSeparator`. `environment` takes only editMode, colorScheme, locale and timeZone.

**Behaviours that look like bugs**
- `Button` ignores `systemImage` unless it also has a `label`; put an `Image` child inside instead.
- `listRowInsets` sets every edge you leave out to **0**.
- Wrapping a row in `ContextMenu` silently disables `List.onMove` drag (long press is drag). Row actions live in swipes, menus or sheets.
- `Text` testIDs don't reach the iOS accessibility tree; `Button` testIDs do. An outer `testID` propagates to every element inside it, so put IDs on the controls themselves.
- The recycling `List.ForEach` (the default) keys rows by slot (`index % capacity`), not by key, so a focused editor remounts (and the keyboard dips) when its index changes. Boards and Home pass `recycling={false}`. With recycling, keep rows memoised with stable callbacks or scrolling janks.
- `List.ForEach` adds the native `onDelete` only when `onDelete` is passed, so swipe to delete appears only then.
- The `offset` modifier is layout-neutral: it moves the drawing, not the frame (the completion circle's 2 pt nudge uses it).
- Toolbar items attach to **each sibling** of `Toolbar.Content` inside `<Toolbar>`: keep the screen's views in one container (a `ZStack`) beside it, or every item repeats once per sibling (doubled buttons, sheets mounted twice).
- In Columns, the paged `TabView` wins the horizontal swipe, so swipe actions exist only in List view.
- Alert buttons are absent from the simulator accessibility tree, and XCTest hides the multi-select toolbar icons and reads "Done Date" / "Done Move to List": verify those with VoiceOver.

**Techniques that work**
- **Keyboard hand-off between rows** (`useKeyboardHandoff`, `EditableTitle`, `CardEntry`):
  - the `TextField` uses `axis="vertical"`, and a `"\n"` in `onTextChange` means Return (`onSubmit` resigns first responder);
  - `onTextChange` is a `'worklet'` (`src/ui/returnKey.ts`, `useReturnKey`, needs `react-native-worklets`, bundled in Expo Go): `@expo/ui` runs it synchronously on the UI thread inside the native text update, so the `"\n"` is stripped (and the U+200B put back) before it is drawn; JS hears about it through `scheduleOnRN`. A plain JS `onTextChange` draws the newline and jumps back a round trip later. Every Return-submitting field (`EditableTitle`, `TagCombobox`, `FieldText`, the card title) uses it;
  - the old field stays mounted ("retiring") until the new one reports focus, with an 800 ms fallback;
  - no `autoFocus`: an `onAppear` modifier calls `setSelection(end, end)` and then `focus()`, because `TextField` only applies a selection that changes after its first render; the focus report repeats `setSelection(end, end)` as a safety net;
  - an empty field holds a zero-width space (U+200B), so Backspace on an empty row is detectable and the caret sits on the text line; strip it from every value read. The placeholder is a single space, not empty.
- **Hiding the line a plain list draws above its first row:** `listRowSeparatorTint('clear')` on the rows (plus `listRowSeparator('hidden')`). Inset-grouped also hides it but shifts the content about 35 pt down and 16 pt right.
- **Title in the bar after scrolling:** `onGeometryChange` on the heading row. A module-level factory, created in a `useState` initializer, records the resting `y` and reports when the row is above it.
- **React Compiler lint** (`react-hooks/refs`, `react-hooks/immutability`) rejects reading or writing refs during render. Read refs only inside event handlers, and build stateful handlers with a module-level factory in a `useState` initializer.

**Drag and nesting**
- `List.ForEach onMove` only reports the gap between two rows. `applyFlatMove` maps it to a parent: a drop between a task and its first subtask nests it there; a drop next to a top-level task outdents it. It cannot make the first subtask of a task, or change a task's level where it sits; hence swipe Indent/Outdent.
- A native `.draggable`/`.dropDestination` modifier compiled in Spike 1 but `List`'s own reorder drag took the gesture. Real drop-to-nest needs a native module and a development build (see [deferred features](README.md#limits-and-deferred-features)).

**Dev server and Fast Refresh**
- Expo Go turns `exp://` into plain HTTP. The `*.on.expo.app` tunnel answers with `301` to HTTPS, and the Fast Refresh websocket cannot follow a redirect, so live updates silently never arrive (full loads do). Open `exps://<host>` or use Expo Go's Development servers list.
- Every restart of `npx expo start --tunnel` gives a new host. If the phone shows stale code, check `ss -tn state established '( sport = :8081 )'` (or the port in use) for a live client, then ask the owner to reopen the project.
- Expo Go's DomWebView "Unable to find view" dev toast can cover the composer or the multi-select toolbar; dismiss it.
