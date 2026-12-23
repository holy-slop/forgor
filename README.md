# Forgor

Forgor brings an Apple Reminders-style workflow to Nextcloud Tasks and Deck on iOS 26+. It runs in Expo Go with Expo SDK 58 and SwiftUI through `@expo/ui`.

## What you can do

- **Reminders** — Add tasks inline, press Return to keep adding, indent or outdent subtasks, drag to reorder and edit details. Set a due date with optional time, accept a date suggestion from the title, repeat a task, or add notes, links and tags.
- **Lists** — Create, rename, recolour, reorder and delete lists. Move whole subtrees between lists. Sort manually or by date or title, show or clear completed reminders and use multi-select for bulk edits.
- **Smart lists** — Today includes overdue items. Scheduled groups upcoming work by day. Both include dated Deck cards with their board name. Open or complete a card directly. A tag shows the reminders and cards carrying it. All, Completed, search and custom filters cover reminders only.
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

For rich text, run Metro from a checkout with its own installed `node_modules`. A worktree symlink to dependencies outside the project can pass tests while Expo DOM components fail to load in development. Use the checkout containing the dependencies and the revision you want to test.

Open the QR code on an iPhone with a compatible Expo Go on the same network.

1. For a demo, tap **Try with sample data**. Explore lists, boards and comments without an account. Leaving the demo discards changes.
2. For your own data, enter your Nextcloud address and tap **Sign in with Nextcloud**. Complete Login Flow v2 in the browser and grant access. Forgor stores the resulting authorization in the device Keychain. Changes in writable lists and boards sync to your account.

## Code map

`App.tsx` enters `src/Root.tsx`, which owns the session and SwiftUI `NavigationStack`. Home opens task lists, smart results and boards. Smart results and boards open cards in a details sheet like the task details sheet (there is no card route); its edits are a draft until Done, and the description is edited in place as Markdown. Search stays on Home.

| Directory | Responsibility |
| --- | --- |
| `src/model` | Pure TypeScript task trees, ordering, recurrence, queries and VTODO codec |
| `src/data` | Account runtime, store, list and board controllers, CalDAV, Deck REST and OCS, local metadata interfaces and in-memory demo |
| `src/platform` | SecureStore and account-scoped SQLite adapters, native link opening |
| `src/features` | Sign-in, Home, lists, smart results, Deck and the TipTap Expo DOM component in `deck/editor` |
| `src/ui` | Shared SwiftUI components, theme and editing interactions |

The Node scripts reuse the model and data layers, so both stay free of platform and UI imports. See the [API reference](docs/nextcloud-api.md) and [v1 decisions](docs/spikes/DECISIONS.md#v1-2026-12).

## Checks

```sh
npx jest
npx tsc --noEmit
npx expo lint
scripts/leak-check.sh
```

Jest covers the model and codec, clients and recovery, demo stores, platform adapters, feature interactions, editor round trips and script guards. Tests live beside their modules in `__tests__`. Write a failing test first for model and data changes. For device checks follow [Morning test](MORNING_TEST.md). See [AGENTS.md](AGENTS.md) for contributor commands.

Run the leak check before pushing. It scans committed changes against local `origin/main`, commit messages and staged and unstaged changes. Missing local configuration skips the corresponding checks with a warning. Use sample data for UI checks and CI.

### iOS demo tests

With a running Expo Simulators demo session, run `e2e/run-flows.sh [filter]` for all four flows or filter by name.

- `01-reminders` checks keyboard entry, due dates, daily repeat and completion.
- `02-lists` creates, renames and deletes a list.
- `03-today-search` finds a dated reminder in Today and search.
- `04-deck` switches board views and columns, adds a card and edits its labels and Markdown description.

**Link EAS Workflows once.** In the Expo dashboard, open the project → GitHub, install the Expo GitHub app, connect the repository and set the base directory if needed. Each push to main then triggers `e2e-ios.yml` in demo mode only. It runs the smoke test and all four flows in a paid simulator session. See [CI](HANDOFF.md#ci) for manual runs.

### Manual integration tests

**These scripts write to Nextcloud.** Reserve the name prefix `Spike Test` for disposable test data. Keep script credentials only in `~/.config/nc-tasks-spike/` (see `scripts/lib/localConfig.ts`), run `npm run nc:login` privately and grant access in the browser. Keep account data out of CI, logs and screenshots.

| Command | Scope |
| --- | --- |
| `npm run nc:setup -- --create` | Create the standing **Spike Test** task list if missing |
| `npm run nc:integration` | Exercise sync, conflicts, ordering and VTODO round trips in that list |
| `npm run nc:lists-integration` | Create temporary lists, test metadata and subtree moves, then permanently remove the test lists |
| `npm run nc:deck-integration` | Exercise columns, cards, labels, due queries and comments on an existing board named exactly **Spike Test** |

`npm run nc:fixtures` reads the test list and **replaces** the local fixture directory. Read the [safety notes](HANDOFF.md#live-scripts) first.

The CalDAV guard in `scripts/lib/testScope.ts` and Deck guard in `scripts/lib/deckScope.ts` check the target before writes. Temporary lists and columns use the **Spike Test** prefix. The scripts clean up their test objects. Deck can retain soft-deleted objects until server cleanup. These guards apply only to scripts.

## Known limitations

- No location triggers, alerts, notifications, flags, priority controls or attachments. Deck omits assignee management and browsing archived items.
- Expo Go supports drag reordering within a group of siblings or a column. Use Indent, Outdent and Move to change parents or columns.
- Deck stores instants. A local 23:59 due time looks date-only and may appear timed in another time zone. Concurrent Deck edits can race.
- Sync needs connectivity. A partial move may need a retry. Sign back in to the same account to resume pending work. Closing the app can lose in-memory drafts and unsynced changes.

See the [developer handoff](HANDOFF.md) and [device and web test checklist](MORNING_TEST.md) for remaining verification.
