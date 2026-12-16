# Forgor

Forgor brings an Apple Reminders-style workflow to Nextcloud Tasks and Deck on iOS 26+. It runs in Expo Go with Expo SDK 58 and SwiftUI through `@expo/ui`.

## What you can do

- **Reminders** — Add tasks inline, press Return to keep adding, indent or outdent subtasks, drag to reorder and edit details. Set a due date with optional time, accept a date suggestion from the title, repeat a task, or add notes, links and tags.
- **Lists** — Create, rename, recolour, reorder and delete lists. Move whole subtrees between lists. Sort manually or by date or title, show or clear completed reminders and use multi-select for bulk edits.
- **Smart lists** — Today includes overdue items. Scheduled groups upcoming work by day. Both include dated Deck cards with their board name. Open or complete a card directly. All, Completed, search, tags and custom filters cover reminders only.
- **Deck** — Create, edit, archive and delete boards. Create, rename, reorder and delete columns. Switch between List (one section per column) and Columns (swipe between pages). Drag cards within a column and use **Move to…** across columns.
- **Cards** — Create and edit cards, set due dates, mark done or reopen, archive and delete. Edit Markdown descriptions as rich text or source, manage coloured label badges, read comments and add, edit or delete your own.
- **On this device** — List groups, sections, custom smart lists and view preferences stay local to the account. List icons use a custom DAV property with a local fallback.

**Does order look lost on the web?** Check the Nextcloud Tasks sort mode. Switch to manual order to see the saved drag order. Sorting by title or due date can hide it. Forgor writes task order to `X-APPLE-SORT-ORDER` and list order to `calendar-order`.

## Run in Expo Go

From a clean checkout with Node.js and npm installed, run

```sh
npm ci
npx expo start --go
```

Open the QR code on an iPhone with a compatible Expo Go on the same network.

1. For a demo, tap **Try with sample data**. Explore lists, boards and comments without an account. Leaving the demo discards changes.
2. For your own data, enter your Nextcloud address and tap **Sign in with Nextcloud**. Complete Login Flow v2 in the browser and grant access. Forgor stores the resulting authorization in the device Keychain. Changes in writable lists and boards sync to your account.

## Code map

`App.tsx` enters `src/Root.tsx`, which owns the session and SwiftUI `NavigationStack`. There is no Expo Router.

| Directory | Responsibility |
| --- | --- |
| `src/model` | Pure TypeScript task trees, ordering, recurrence, queries and VTODO codec |
| `src/data` | Account and list controllers, CalDAV, Deck REST and OCS, local metadata interfaces and in-memory demo |
| `src/platform` | SecureStore and account-scoped SQLite adapters |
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

Run the leak check before pushing. It scans committed changes against local `origin/main`, commit messages and staged and unstaged changes. Missing local configuration skips the corresponding checks with a warning. Use sample data for UI checks and CI.

### Manual integration tests

**These scripts write to Nextcloud.** Reserve the name prefix `Spike Test` for disposable test data. Configure the scripts locally outside the checkout (see `scripts/lib/localConfig.ts`), run `npm run nc:login` privately and grant access in the browser. Keep account data out of CI, logs and screenshots.

| Command | Scope |
| --- | --- |
| `npm run nc:setup -- --create` | Create the standing **Spike Test** task list if missing |
| `npm run nc:integration` | Exercise sync, conflicts, ordering and VTODO round trips in that list |
| `npm run nc:lists-integration` | Create temporary lists, test metadata and subtree moves, then permanently remove the test lists |
| `npm run nc:deck-integration` | Exercise columns, cards, labels, due queries and comments on an existing board named exactly **Spike Test** |

The script guards in `scripts/lib/testScope.ts` and `deckScope.ts` check the target before writes. Temporary lists and columns use the **Spike Test** prefix. The scripts clean up their test objects. Deck can retain soft-deleted objects until server cleanup. These guards apply only to scripts.

## Known limitations

- No location triggers, alerts, notifications, flags, priority controls or attachments. Deck omits assignee management and browsing archived items.
- Expo Go supports drag reordering within a group of siblings or a column. Use Indent, Outdent and Move to change parents or columns.
- Deck stores instants. A local 23:59 due time looks date-only and may appear timed in another time zone. Concurrent Deck edits can race.
- Sync needs connectivity. A partial move may need a retry. Unsynced edits and drafts are at risk if the session expires.

See the forthcoming [device and web test checklist](MORNING_TEST.md) for remaining verification.
