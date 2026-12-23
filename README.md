# Forgor

Forgor brings an Apple Reminders-style workflow to Nextcloud Tasks and Deck on iOS 26+. It runs in Expo Go with Expo SDK 58 and SwiftUI through `@expo/ui`.

## What you can do

- **Reminders** — Add tasks inline, press Return to keep adding, indent or outdent subtasks, drag to reorder and edit details. Set a due date with optional time, accept a date suggestion from the title, repeat a task, or add notes, links and tags.
- **Lists** — Create, rename, recolour, reorder and delete lists. Move whole subtrees between lists. Sort manually or by date or title, show or clear completed reminders and use multi-select for bulk edits.
- **Smart lists** — Today includes overdue items. Scheduled groups upcoming work by day. Both include dated Deck cards with their board name, so deadlines share one view. Open or complete a card directly. A tag shows the reminders and cards carrying it. All, Completed, search and custom filters cover reminders only.
- **Deck** — Create boards from Home. Edit, archive and delete them, and add, rename, reorder and delete columns, in Board Settings. Switch between List (one section per column) and Columns (swipe between pages). Drag cards within a column and use **Move to…** across columns.
- **Cards** — Create cards and edit them in a details sheet like a reminder's: edits are kept until Done, and Cancel discards them. Set due dates, mark done or reopen, archive and delete. Edit Markdown descriptions in place, add and remove coloured tags (Deck labels), read comments and add, edit or delete your own.
- **On this device** — List groups, custom smart lists and view preferences stay local to the account. List icons use a custom DAV property with a local fallback.

**Does order look lost on the web?** Check the Nextcloud Tasks sort mode. Switch to manual order to see the saved drag order. Sorting by title or due date can hide it. Forgor writes task order to `X-APPLE-SORT-ORDER` and list order to `calendar-order`.

## Run in Expo Go

From a clean checkout with Node.js and npm installed, run

```sh
npm ci
npx expo start --go
```

Add `--tunnel` (and a fixed `--port` if you like) when the phone is not on the same network; see the Fast Refresh note in [AGENTS.md](AGENTS.md#expoui-quirks).

For rich text, run Metro from a checkout with its own installed `node_modules`. A worktree symlink to dependencies outside the project can pass tests while Expo DOM components fail to load in development. Use the checkout containing the dependencies and the revision you want to test.

Open the QR code on an iPhone with a compatible Expo Go on the same network.

1. For a demo, tap **Try with sample data**. Explore lists, boards and comments without an account. Leaving the demo discards changes.
2. For your own data, enter your Nextcloud address and tap **Sign in with Nextcloud**. Complete Login Flow v2 in the browser and grant access. Forgor stores the resulting authorization in the device Keychain. Changes in writable lists and boards sync to your account.

### Checking on a phone

Device checks happen on the owner's iPhone: open Forgor in Expo Go on iOS 26+, choose **Try with sample data** and stay in demo. Record the screen, taps and actual result for any failure, and take screenshots only in demo. Things worth checking by hand because nothing else covers them:

- Native VoiceOver speech, Dynamic Type at the largest size, light and dark mode, 12/24-hour time, caret continuity and keyboard timing.
- Taps on multi-button rows (see [SwiftUI List rows](AGENTS.md#swiftui-list-rows)).
- Comment edit and delete, board and tag recolour, Move to column and the offline, 401 and 412 flows were never covered by an automated or QA run.
- Move Results/Dismiss (needs a failed move), List Unavailable and Home's kept-text notice (need a list to vanish while open) are covered only by Jest; demo cannot trigger them.
- Interop with tasks *created in the Nextcloud Tasks web app* is still proven only by fixtures modelled on the web's source. Pending on a real account: recurrence end dates ("ends on" day near midnight), whether the web still shows a repeat badge after the final occurrence, and tags containing an escaped comma.

Known gaps seen on the phone:

- Expo Go's DomWebView "Unable to find view" dev toast can cover the composer or the multi-select toolbar. Dismiss it.
- The + bubble can half-cover the (i) of the last row while typing (fixing it cost keyboard focus). Scroll to reach it.
- Smart lists do not scroll to an off-screen draft automatically. Scroll past long Overdue sections to focus it.
- Expo Go does not forward the calendar tint. Opening a menu with no field focused raised the keyboard on the simulator (also in Photos); confirm on the device.
- Polish to check on the device: board heading hairlines and the initial position of newly created lists.

## Code map

`App.tsx` enters `src/Root.tsx`, which owns the session and SwiftUI `NavigationStack`. Home opens task lists, smart results and boards. Smart results and boards open cards in a details sheet like the task details sheet (there is no card route); its edits are a draft until Done, and the description is edited in place as Markdown. Search stays on Home.

| Directory | Responsibility |
| --- | --- |
| `src/model` | Pure TypeScript task trees, ordering, recurrence, queries and VTODO codec ([contract](src/model/CONTRACT.md)) |
| `src/data` | Account runtime, store, list and board controllers, CalDAV, Deck REST and OCS, local metadata interfaces and in-memory demo |
| `src/platform` | SecureStore and account-scoped SQLite adapters, native link opening |
| `src/features` | Sign-in, Home, lists, smart results, Deck and the TipTap Expo DOM component in `deck/editor` |
| `src/ui` | Shared SwiftUI components, theme and editing interactions |

The Node scripts reuse the model and data layers, so both stay free of platform and UI imports. See the [API reference](docs/nextcloud-api.md) for wire formats and [AGENTS.md](AGENTS.md) for repository rules, UI preferences and `@expo/ui` quirks.

### Architecture and data flow

1. `App.tsx` → `src/Root.tsx` restores the session or offers login and demo. Root owns the SwiftUI NavigationStack. Under `src/features/`, `home/HomeScreen.tsx` leads to `tasks/TaskListScreen.tsx`, `smart/SmartScreen.tsx` and `deck/DeckBoardScreen.tsx`. Boards and due results open cards in `deck/CardDetailsSheet.tsx`, a sheet over the current screen built from the same frame as the task details sheet (`ui/details/`); its edits are a draft until Done. `deck/CardDescriptionField.tsx` shows the description read-only through the TipTap bridge in `deck/editor/` and edits it as raw Markdown. Lists, groups, boards and tags are edited in Settings sheets built on `ui/details/SettingsSheet.tsx` (`home/Editor.tsx`, `deck/BoardSettings.tsx`, `home/TagSettings.tsx`), opened from the gears in Home's Edit mode and from the list and board ••• menus. Tag renames and deletions apply across lists and boards (`home/tagEdit.ts`).
2. `src/data/accountRuntime.ts` creates the authenticated clients, write session, account store and registry of board controllers. Demo uses `src/data/demo/` and memory stores: an in-memory CalDAV store with ETags and 412, seeded through the production codec, and the real Deck client over a simulated Deck server (`data/deck/memoryServer.ts`) that wipes omitted fields like Deck does, so tests expose incomplete PUTs. `src/platform/accountStorage.ts` handles Keychain access and `localMeta.ts` supplies account-scoped SQLite for preferences, groups, smart filters and transfer records.
3. `src/data/accountStore.ts` discovers lists (VTODO-capable calendars, including mixed ones, minus Deck's generated calendars), loads all of them for the Home counts and reloads a list only when its ctag changed (lists without a ctag every time). It shares a controller per list across screens. `taskListController.ts` exposes optimistic snapshots and serializes pending changes through `caldav/`. The model patches VTODOs while preserving unfamiliar properties. Refresh keeps the original edit base. On 412 only a verified match to an uncertain write permits continuing with a new ETag. Otherwise a conflicting server version wins with a notice.
4. Subtree MOVE locks both lists, checks collisions and moves parents first with `Overwrite: F`. Reconcile both sides after interruption. Destination UIDs count as moved before local membership cleanup. Use the saved record to retry remaining work. Multiple failures can leave the outcome unclear.
5. `src/data/deck/boardController.ts` runs one FIFO queue per board. GET before full PUT protects unrelated fields, though another writer can still race. A persistent edit 404 drops that operation with a notice after refresh and at most one retry. Failed comment sends retain text for manual review. Only the latest due request publishes to Today and Scheduled.
6. HTTP or OCS 401 pauses writes. `src/features/auth/ExpiredSession.tsx` prompts over the mounted UI. Renew the same account to resume controllers with current data. The transport never resends captured bodies. Missing or read-only lists retain pending counts and offer Discard. Unavailable cards expose unsent comment text for Copy. Confirmed discard stops sends before cleanup. See the [recovery policy](docs/nextcloud-api.md#client-recovery-policy) and the [recovery rules](AGENTS.md#recovery-rules).

### Libraries

| Need | Choice | Why |
| --- | --- | --- |
| CalDAV discovery and reads | tsdav | Runs on Hermes; handles discovery, `REPORT` and `MKCALENDAR`. ts-caldav was rejected: its update rebuilds the whole ICS from its own model and drops unknown properties. |
| CalDAV writes, Deck | plain `fetch` | `If-Match`, `If-None-Match: *` and 412 stay explicit, and the body is exactly the codec's ICS. |
| iCalendar | ical.js | A component tree that keeps unknown properties, parameters and subcomponents, so the codec changes only what changed. |
| Sign-in | Login Flow v2 + `expo-web-browser` | The user signs in on the server's own page; the app only ever holds an app password (named "Forgor (iOS)" on the server). |
| Secrets | `expo-secure-store` | Key `nextcloud.account.v1`, `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`: not backed up, not synced. Signing out revokes the app password on the server, then deletes the key. |
| Rich text | TipTap v3 in an Expo DOM component | Deck stores Markdown and Expo Go supports the web editor. TipTap and `marked` are pinned together. |

### Local storage

- SQLite key-value storage is account-prefixed and injected from the platform layer; demo uses disposable memory.
- Metadata and unfinished moves survive sign-out for same-account recovery. A corrupt move record blocks sending rather than guessing.
- The list icon is the dead property `{urn:forgor}list-icon` with a local fallback (some servers may refuse dead properties).
- Board view and the selected column are remembered per board, by stack ID, because a column's position changes on reorder.

## Checks

```sh
npx jest
npx tsc --noEmit
npx expo lint
scripts/leak-check.sh
```

Jest covers the model and codec, clients and recovery, demo stores, platform adapters, feature interactions, editor round trips and script guards. Tests live beside their modules in `__tests__`. Write a failing test first for model and data changes. For device checks see [Checking on a phone](#checking-on-a-phone). See [AGENTS.md](AGENTS.md) for contributor commands.

Run the leak check before pushing. It scans committed changes against local `origin/main`, commit messages and staged and unstaged changes. Missing local configuration skips the corresponding checks with a warning. Use sample data for UI checks and CI.

### iOS demo tests (kept, not run)

`e2e/demo-smoke.sh` and `e2e/run-flows.sh [filter]` drive the demo on an Expo Simulators session. **They are no longer run:** cloud simulator sessions cost money and the plan's minutes are used up. Keep them current by static checks: every testID they use must exist in `src/` (grep for it), and `bash -n` must pass.

- The smoke test covers the demo list, the keyboard flow, list search and Show Completed.
- `01-reminders` checks reminder entry, details (due date, repeat and a tag), completion and repeat, and renaming a tag from its Home gear.
- `02-lists` creates a list, opens List Settings, renames it from the Home gear and deletes it.
- `03-today-search` finds a dated reminder in Today and search.
- `04-deck` covers List and Columns views, the leading circle and (->), in-place title edits, the card sheet's tags, description, Archive and Delete, and Board Settings.

The runner takes a flow name substring (for example `e2e/run-flows.sh today-search`), continues after failures and exits nonzero if any flow failed.

## CI

EAS Workflows run `.eas/workflows/checks.yml` (Jest, tsc, lint on a Linux worker) on every push and on pull requests targeting main. CI never sees Nextcloud credentials.

`.eas/workflows/e2e-ios.yml` runs both e2e scripts in one paid simulator session. It has no push trigger and runs only by hand (`eas workflow:run`), which is not done. Do not add a push trigger.

**Link EAS Workflows once.** In the Expo dashboard, open the project → GitHub, install the Expo GitHub app, connect the repository and set the base directory if needed. Verify a `checks.yml` run appears on the next push.

## Manual integration tests

**These scripts write to Nextcloud.** Read the [live script rules](AGENTS.md#live-scripts) first. Reserve the name prefix `Spike Test` for disposable test data. Keep script credentials only in `~/.config/nc-tasks-spike/` (see `scripts/lib/localConfig.ts`), run `npm run nc:login` privately and grant access in the browser. Keep account data out of CI, logs and screenshots.

| Command | Scope |
| --- | --- |
| `npm run nc:setup -- --create` | Create the standing **Spike Test** task list if missing |
| `npm run nc:integration` | Exercise sync, conflicts, ordering and VTODO round trips in that list |
| `npm run nc:lists-integration` | Create temporary lists, test metadata and subtree moves, then permanently remove the test lists |
| `npm run nc:deck-integration` | Exercise columns, cards, labels, due queries and comments on an existing board named exactly **Spike Test** |

`npm run nc:fixtures` reads the test list and **replaces** the local fixture directory `src/model/__tests__/fixtures/nextcloud/`.

The CalDAV guard in `scripts/lib/testScope.ts` and Deck guard in `scripts/lib/deckScope.ts` check the target before writes. Temporary lists and columns use the **Spike Test** prefix. The scripts clean up their test objects. Deck can retain soft-deleted objects until server cleanup. These guards apply only to scripts.

## Limits and deferred features

- No location triggers, alerts, notifications, flags, priority controls or attachments. Deck omits assignee management and browsing archived items. Sharing management, reminder images, templates, print, a custom app icon and TestFlight distribution are outside v1.
- Expo Go supports drag reordering within a group of siblings or a column. Use Indent, Outdent and Move to change parents or columns. Native drop-to-nest and cross-column drag need a development build: a SwiftUI module registered through `@expo/ui`'s `ViewModifierRegistry` that drives the drag itself (do not combine `.draggable` with `List.onMove`). A development build on a physical iPhone needs an Apple Developer Program account; a simulator build does not.
- Sync needs connectivity. A partial move may need a retry. Sign back in to the same account to resume pending work.
- Restarting loses in-memory drafts, kept titles and queued edits. Even after renewal, missing or read-only lists can retain pending work.
- SQLite move records survive sign-out. Corruption blocks sending. After both a lost MOVE response and a failed refresh, inspect both lists. A missing read after a PUT without an ETag may retain only a later title edit; verify the other fields.
- Deck has no conditional card PUT. Concurrent edits can race, and late delivery can duplicate a manual comment resend. Deck stores instants: a local 23:59 due time means date-only, so that exact time is ambiguous and travel can reveal a time.
- Recheck embedded time-zone transitions and the first repeated hour after ical.js upgrades.

## Refactor backlog

- Add a demo fault hook to fail a batch move or hide a list during inline editing. Exercise Move Results, Retry Move, List Unavailable and Home recovery on native iOS without an account.
- Revisit automatic scrolling when SwiftUI List supports positioning a draft. Keep off-screen drafts until mount or cancellation. Avoid rebuilding the list on keyboard transitions to preserve focus.
- Replace deprecated React Native Clipboard for recovery text.

Larger extractions. Paths start at `src/`. Keep existing behaviour tests through each extraction.

| Group | Scope and starting files |
| --- | --- |
| G1 | Split large screens and share row bindings, notice selection and confirmations. `features/tasks/{TaskListScreen,ListPanel,TaskListToolbar,TaskRow}.tsx`, `features/tasks/useRowActions.ts`, `features/smart/{SmartScreen,SmartEditor,Results,useSmartRows}.tsx`, `features/home/{HomeScreen,Editor}.tsx`, `features/home/{useHome,operations}.ts`, `ui/components/NoticeAlert.tsx` and `features/tasks/__tests__/screenLocks.test.tsx` plus `features/smart/__tests__/{screens,rows}.test.tsx` if needed |
| G2 | Extract board transforms, label commands and comment recovery behind one queue. `data/deck/boardController.ts` |
| G3 | Separate transfer records and move orchestration from write reconciliation. Preserve list locks. `data/accountStore.ts`, `data/taskListController.ts` |
| G6 | Share field retirement timers and extract board preferences, page selection and column layout. `features/tasks/useKeyboardHandoff.ts`, `features/deck/{CardEntry,DeckBoardScreen}.tsx` |
| G7 | Share local date formatting while keeping wording with screens. `features/tasks/TaskRowDetails.tsx`, `features/tasks/details/dueLogic.ts`, `features/deck/board.ts`, `features/smart/logic.ts` and `features/deck/__tests__/board.test.ts` if needed |
| G8 | Extract the styles and layout observers from the read-only description renderer `features/deck/editor/DescriptionEditorDom.tsx`. `features/deck/CardDescriptionField.tsx` and the `features/deck/editor/` wrapper, DOM view, controller, types, barrel and tests |
| G9 | Separate date and search helpers from query composition and isolate persistence. `model/{queries,index}.ts`, `data/local/index.ts`, `model/__tests__/queries.test.ts` and `features/smart/__tests__/logic.test.ts` |
| G10 | Share CalDAV fixtures and explicit request gates. Move demo fault injection into test helpers. `data/memoryStore.ts`, `data/deck/{memoryServer,memoryStore}.ts`, and the account, list, Deck and demo test harnesses that use their instrumentation, including `data/deck/__tests__/client.test.ts`, `features/deck/__tests__/CardDescription.test.tsx`, `features/tasks/__tests__/transfers.test.ts`, `features/tasks/details/__tests__/session.test.ts` and the script guard tests |
