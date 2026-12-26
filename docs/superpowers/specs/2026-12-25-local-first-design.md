# Local-first Forgor: design

Date: 2026-12-25. Branch: `local-first` (from `offline-sync` at `dd9bee2`), worktree `.claude/worktrees/local-first`.

## Intent

`offline-sync` made every feature work offline, but the app is still built online-first with offline added on. It opens on a sign-in screen. Without an account the only choice is a demo that throws its data away. List and board controllers hold the server copy in memory and write a mirror to SQLite after the fact. Screens fetch data when they open. Server mechanics surface in the UI: loading states, a list reserved during a move, "still moving" rows that refuse edits, per-list refused-write and error banners, and kept titles.

The owner wants Forgor to **be usable without an account and feel that way**. The device holds the main copy of everything. Nextcloud is somewhere a list or board can *also* live, and it syncs in the background. Storage location is nearly invisible: Home stays one mixed view, and the only place a location shows is a **Location** row in List Settings and Board Settings. The secondary goal is that a **new backend can be plugged in later** without touching the UI or the local model.

The owner chose a **single source of truth with state-based sync** (approach A below).

## Goals

1. **No account needed.** Launch opens Home straight away, on data stored on the device. Lists, reminders, boards, columns, cards, tags and comments all work and persist with no account. Signing in to Nextcloud is optional and done from Home.
2. **One local source of truth.** Every screen reads only from the local store. Every edit is a local transaction that is visible at once and persisted. No screen awaits the network, shows a loading state for its data or refuses an edit because of sync state.
3. **Location per list and board.** List Settings and Board Settings get a Location row (On This Device / Nextcloud) once an account is connected. Changing it moves the whole list or board in the background while it stays fully usable.
4. **State-based sync.** Each synced item stores its last synced copy (the base) next to the local copy. Sync sends the difference, pulls the cloud's changes and merges three ways with the existing merge rules and conflict editor. There are no replayed operation queues.
5. **Backend adapters.** Nextcloud (CalDAV for lists, Deck for boards) is one adapter behind a backend-neutral interface. The demo server is another. A future backend implements the same interface and declares what it supports.
6. **Quiet sync.** Network trouble never shows as a banner or as a state on a row. Problems that need the user (conflicts, refused changes, a list gone in the cloud) go to one place: the conflict sheet, extended to sync issues.
7. **Keep the branch's guarantees.** The conflict catalogue, merge rules, byte-for-byte VTODO preservation, Deck full-PUT-over-fresh-read, lost-response recovery and "never auto-resend a comment that may have posted" all hold.

## Non-goals

- More than one Nextcloud account at a time (the adapter interface allows it later).
- Sync while the app is closed (unchanged from `offline-sync`).
- A second real backend now. Only the interface and the demo adapter.
- Visual polish of the conflict sheet beyond what the new issue kinds need.
- Assignees, attachments and archived-item browsing (still out of scope).

## Anti-goals

- **Silent loss.** No path drops a local or cloud change without a merge rule that keeps both intents or an explicit choice by the user. That includes location changes and sign-out.
- **Online-first leftovers.** No loading spinner for data that is on the device, no "still moving" or reserved state, no per-row sync badges other than the existing held mark for conflicts, and no edit refused because a sync is running. Read-only stays only where it is a real permission (a calendar or board shared read-only).
- **Writing what nobody changed.** Unchanged fields are never written. Unknown VTODO properties, Deck fields Forgor doesn't edit and other clients' RRULE exceptions survive every sync.
- **Breaking purity.** `src/model` and `src/data` stay free of React, React Native, `@expo/ui` and `expo-*`, so the Node scripts run the real store, engine and adapters.
- **Breaking interop** with the Nextcloud Tasks web app (`RELATED-TO;RELTYPE=PARENT`, `X-APPLE-SORT-ORDER`, Deck date conventions).

## Constraints

- Expo SDK 58 in Expo Go, iOS 26+, no custom native code, no new native modules. `expo-sqlite`, `expo-network` and `expo-clipboard` are already in use.
- Navigation stays the `@expo/ui` `NavigationStack` in `src/Root.tsx`; no Expo Router. Sheets stay sheets.
- `AGENTS.md` rules: TDD for `src/model` and `src/data`; `npx jest`, `npx tsc --noEmit` and `npx expo lint` before anything is reported done; server writes only from `scripts/` through the scope guards; the app is tested in demo mode (and now device-only mode, which never touches a server); never EAS simulators; secrets never in commits or logs.
- CalDAV has ETags and 412. Deck has no conditional writes and one-second `lastModified`, so the read-then-write race stays (documented, as today). Deck maps a missing id to 403, so "deleted" vs "forbidden" is told apart by re-reading the listing.
- Sign-in stays Login Flow v2 only.

## Approaches considered

| Approach | Trade-off | Verdict |
| --- | --- | --- |
| **A. One local database, state-based sync.** Items carry a base and a local copy; sync diffs, merges and writes; adapters read and write items | One source of truth, simplest model for the UI and for a new backend. Rewrites the branch's sync machinery; every edge case it handles must be ported and re-tested | **Chosen by the owner** |
| B. Device as a fake server. Make the demo's memory CalDAV/Deck servers persistent and treat device lists as lists on a server that never fails | Least work, reuses moves for location changes. Everything stays Nextcloud-shaped, Nextcloud lists keep their online-first behaviour, a new backend must imitate CalDAV and Deck | Rejected: works against both goals |
| C. Local database in front, current sync behind an adapter. UI on a local store; the existing task records and Deck op queue move behind a Nextcloud adapter | Same user experience as A and keeps tested code, but two records of truth (what you see vs what is left to send) must be kept in step, and each backend needs its own queue | Rejected by the owner in favour of A's simpler model |

## Architecture

```mermaid
flowchart LR
  UI[Screens and sheets] -->|useQuery| LS[LocalStore]
  UI -->|mutations| LS
  LS --> P[(forgor.db: records)]
  ENG[SyncEngine] <--> LS
  SCH[SyncScheduler] --> ENG
  NET[Connectivity + foreground] --> SCH
  ENG --> NC[NextcloudAdapter: CalDAV + Deck]
  ENG --> DEMO[DemoAdapter: memory servers]
  ENG --> CC[ConflictCenter]
  UI --> CS[Conflict and issues sheet] --> CC
  M[model/merge, textMerge, deck merge] -.used by.-> ENG
```

### Domain model (backend-neutral)

New types under `src/model/entities.ts` (pure):

| Entity | Fields (local copy) |
| --- | --- |
| `List` | `id`, `name`, `color`, `icon?`, `order`, `readOnly` |
| `Task` | the existing `Task` (its `uid` is the id, as VTODO UIDs are global) plus `listId` |
| `Board` | `id`, `title`, `color`, `archived`, `canManage`, `canEdit` |
| `Column` | `id`, `boardId`, `title`, `order`, `isDoneColumn?` |
| `Card` | `id`, `columnId`, `title`, `description`, `order`, `due`, `done`, `archived`, `labelIds` |
| `Label` | `id`, `boardId`, `title`, `color` |
| `Comment` | `id`, `cardId`, `message`, `author`, `createdAt`, `mine` |

All ids are local, opaque UUIDs created on the device, **tasks included**: a task's VTODO `UID` is ordinary data (`uid`), because the same UID can sit in two calendars on a real server. Server ids (calendar URLs, hrefs, Deck numbers, comment ids) live only in sync metadata. This removes temporary negative ids and id-remapping across the app.

`Task` keeps `parentUid` (resolved to the parent's local id inside the store; the UID is what goes on the wire) and `sortOrder`.

**Data Forgor doesn't edit travels with the item.** Each row keeps an opaque `origin` payload from the backend it last synced with: the raw ICS for a task (unknown properties, `PRIORITY`, alarms, other clients' RRULE exceptions), the raw Deck JSON for cards, boards, columns and labels (assignees, attachments, owner, start date). It stays when the item moves to the device, at sign-out Keep and across a location change. When the item is created again on a backend of the same kind, the adapter builds the payload over `origin` (for a task, `updateTodoIcs(origin, …)` instead of a fresh ICS), so moving back and forth loses nothing. A backend of another kind ignores it. Card and column fields follow today's `DeckCard`/`DeckStack` conventions (due format from `src/model/due.ts`, `done` as an ISO instant).

### LocalStore

`src/data/store/` (pure). An in-memory, normalized set of tables (one map per entity), the single source the UI reads.

- **Mutations** are transactions: `store.transact(tx => …)` applies changes to memory, notifies subscribers once and hands one batch of record writes to persistence. The existing pure task logic (`src/model/actions`, tree, ordering, recurrence) runs inside transactions as it does inside controllers today.
- **Reads** are selectors. React binds them with `useSyncExternalStore` through a thin `useQuery(selector)` hook in `src/ui`. Derived views (a list's visible rows, Home counts, smart results, tag results, search, Today/Scheduled including dated cards) are selectors over the store, memoized per input. The Deck "due across boards" request goes away: dated cards are already in the store.
- **Persistence** reuses `SyncStore` (`get`, `scan`, `batch`) and `writeBehind.ts`: one record per entity row, keyed `<entity>/<id>`, values `{ v: 1, value: { data, sync } }`. One SQLite file `forgor.db` for the device (not per account). The platform side stays `src/platform/syncStore.ts`. At launch the store hydrates fully from records before the first render of Home. Data sizes (one person's tasks and boards) make a full in-memory mirror fine.
- **Why in-memory plus records, not live SQL queries:** it keeps `src/data` platform-free and runnable in Node and Jest, reuses the proven persistence layer and gives synchronous reads to the UI.

`LocalMeta` (groups, smart lists, view preferences, recent tags, icon fallback) becomes device-wide instead of per account, and is keyed by local list and board ids instead of list URLs and Deck ids. Column preferences use local column ids.

### Sync metadata per row

Each row's record has a `sync` part, absent for device-only items:

```ts
interface SyncMeta {
  backend: string;               // adapter id, e.g. 'nextcloud'
  remote?: RemoteRef;            // server identity: calendar URL + href/etag, Deck id + lastModified, comment id
  base?: EntitySnapshot;         // the item as last synced (for tasks also the raw ICS)
  deleted?: { reason: 'user' | 'clear' } // tombstone until the delete is synced
  held?: string;                 // conflict id: not sent, still editable (decision 12)
  refused?: { message: string; attempts: number }
  uncertain?: unknown[];         // candidate payloads of a write whose answer was lost
  sent?: { at: string; known: string[] } // create stamp for adoption after a lost response (decision 8)
}
```

**Dirty** is computed: the local copy differs from `base` in a field Forgor syncs, or the row has no `remote` yet, or a tombstone. There is no separate queue. Repeated edits coalesce by construction.

**Location** is the container's: a list's or board's `sync.backend`, or none for On This Device. Contents follow their container. A list or board whose wanted location differs from where it is synced carries `relocating: { from }` until the move has synced (below).

### Backend adapters

`src/data/backends/types.ts` defines the interface. Adapters do I/O and wire formats only; merging, conflicts and ordering belong to the engine.

**An adapter implements reminders, boards or both** (owner requirement). The adapter is a shell with two optional parts, each a complete, independent interface; nothing in the engine, store or UI assumes an adapter has both.

```ts
interface BackendAdapter {
  id: string; label: string;      // 'nextcloud', 'Nextcloud'
  lists?: ListsBackend;           // reminders: lists and tasks
  boards?: BoardsBackend;         // boards: columns, cards, labels, comments
}

interface ListsBackend {
  supports: { listIcons: boolean; subtasks: boolean; recurrence: boolean };
  listContainers(cursor?): Promise<Listing<RemoteList>>;    // with change tokens (ctag)
  readContents(listRef, cursor?): Promise<RemoteTask[]>;
  readTask(ref): Promise<RemoteTask | 'gone'>;               // fresh copy for a merge
  createList / updateList / removeList(...): Promise<WriteResult>;
  createTask / updateTask(ref, base, merged) / removeTask / moveTask?(ref, toList): Promise<WriteResult>;
}

interface BoardsBackend {
  supports: { comments: boolean; labels: boolean; doneColumns: boolean };
  listContainers(cursor?): Promise<Listing<RemoteBoard>>;   // with change tokens (lastModified)
  readContents(boardRef): Promise<{ columns; cards; labels }>;
  readCard(ref): Promise<RemoteCard | 'gone'>;
  readComments?(cardRef): Promise<RemoteComment[]>;
  // create / update / remove for boards, columns, cards, labels; comments if supported
}

type WriteResult = { ok: true; remote; base } | { ok: false; outcome: 'stale' | 'gone' | 'refused' | 'offline' | 'auth' | 'transient'; fresh?; message? };
```

- The engine syncs each part on its own: a pass for a backend runs its lists part, its boards part, or both, and one part failing never stops the other.
- The Location row of a list offers only backends with a `lists` part; a board's only those with a `boards` part. New lists go to the connected backend that has a `lists` part, else the device; new boards likewise. Several connected backends are supported by the store and the engine (for example one for reminders and another for boards); the v1 UI connects only Nextcloud or the demo server.
- Optional features inside a part (`supports`) hide their UI for items stored there: no comments section on a board whose backend lacks comments, no icon row for a list whose backend can't store icons (device fallback stays), and so on. Data the backend can't hold stays local on the row rather than being dropped.
- Parts may also be missing at runtime: Nextcloud without the Deck app has no `boards` part (Deck's 404 at discovery), so boards can't be moved there and nothing about boards is shown as an error.
- Tests include a lists-only and a boards-only fake adapter, so no code path quietly requires both.

- **`NextcloudAdapter`** (`src/data/backends/nextcloud/`) wraps the existing `caldav/` and `deck/client.ts`, `transport.ts` and the VTODO codec. It keeps: `updateTodoIcs` onto the fresh ICS so unknown properties survive; `If-Match` and 412 as `stale` with the fresh copy; uncertain candidates matched on 412; MKCALENDAR with a locally chosen slug and a new slug on 405/409; the list icon dead property with local fallback; Deck GET-then-full-PUT, label assign and unassign calls, done-column side effects, 403 told apart by re-listing; create adoption after a lost response (decision 8); WebDAV MOVE with `Overwrite: F`, parents first and collision checks; comment POSTs stamped and never resent on their own.
- **`DemoAdapter`** (`src/data/backends/demo/`) is the Nextcloud adapter over the existing in-memory CalDAV store and Deck memory server, with `DemoFaults` (offline switch, scripted cloud edits, fail next move, hide a list). The memory servers' state is saved as records (`demo/…`) and restored at launch, so a connected demo survives a restart and stored remote refs keep pointing at something. Disconnecting asks **Remove from This iPhone** / **Keep on This iPhone** like sign-out (so lists the user moved into the demo are never lost without a choice), then clears the demo records.
- The **write session** (401 pause and renewal) and `errorCategory` stay, used by the Nextcloud adapter and reported to the engine as `auth` and `offline`.

### SyncEngine

`src/data/sync/engine.ts` (pure), driven by the existing `SyncScheduler` (triggers, debounce, backoff, connectivity; it keeps its passes but calls the engine instead of controllers).

One pass per connected backend:

1. **Push containers.** List and board creates (so contents know their remote container), field changes (name, colour, order, icon), relocations' target creates.
2. **Pull listing.** Containers with change tokens. New remote containers become rows (they appear on Home as they arrive; no loading state). Gone or read-only containers with pending work become conflicts (#28, #30, #48).
3. **Per container whose token changed or that has dirty rows:** pull its contents, then reconcile each row:
   - clean row, cloud changed → take the cloud as both base and local;
   - dirty row, cloud unchanged → push;
   - dirty row, cloud changed → `mergeTask` / `mergeCard` / text and scalar merges (unchanged rules, `docs/conflicts.md`). No conflicts: the merge becomes local, the fresh copy becomes base, push the merge. Conflicts: auto-merged fields apply, the row is held with a `Conflict` in the `ConflictCenter`.
   - Pushes run in dependency order: container before contents, parent task before child, column before card, label before its assignment; deletes run children before containers. A held or refused row holds only what depends on it (decision 12's rules carry over as dependency rules: a held new parent holds its subtasks, a held card holds deleting its column, a tag it carries and archiving or deleting its board).
4. **Moves.** A task whose `listId` changed within one backend is a `move` (CalDAV MOVE, then a field update if also edited, #21). A card whose `columnId` changed is part of its update. A move where the cloud moved it elsewhere is `moveClash` (#22, #37). There is no lock: the row is usable throughout, and its later edits are simply part of its dirty state.
5. **Comments.** Pulled for cards whose `commentsCount` changed and for open cards. New local comments are rows without `remote`: pushed with a `sent` stamp; after a lost response they are refused ("may already be posted"), never resent on their own.
6. **Relocations** (below).

Outcome handling per item: `offline` and `auth` stop the pass for that backend quietly (scheduler backoff, write session renewal). `transient` retries with backoff and becomes `refused` after 5 attempts. `refused` keeps the local edit, marks the row and adds a sync issue (Retry / Discard My Change). `gone` goes through the existence cases (#14, #15, #39, #40). `stale` goes to the merge.

**Crash safety:** before a write, the candidate payload is stored as `uncertain` (or the create stamped `sent`), in the same batch as anything else that changed. The new base is stored with the write's result. So a crash between a landed write and its stored result resolves through the 412 candidate match or create adoption, as on `offline-sync`.

### Changing a location

The Location row (List Settings, Board Settings) lists On This Device plus each connected adapter that supports the item kind. It is hidden while no account is connected. Changing it records the wanted location on the container at once; the UI shows the new value immediately and the list or board stays fully usable.

- **Device → Nextcloud:** the engine creates the container on Nextcloud, then pushes every row as a create. Rows then sync normally.
- **Nextcloud → device:** before saving, a confirmation says the list or board will be deleted from Nextcloud and other devices will lose it (**Move to This iPhone** / Cancel). There is no "keep a copy" choice (owner decision), so the same list never exists in both places. The engine first pulls and merges once, so unseen cloud edits come in (conflicts resolve as usual), then deletes the container on the server and drops the sync metadata. If the cloud added or changed items since that pull, it records `containerDeleteChanged` (#29, #51) instead of deleting; until that is resolved the container stays synced.
- **Nextcloud → another backend** (future): create on the target, then delete from the source, with the same confirmation.
- **Moving a reminder or card between containers in different locations** (Move to List across locations): a create on the target and a delete on the source, without asking (the user moved it).
- **Comments when a board changes location.** Device → Nextcloud: comments are reposted in their order, one POST each, under the usual rule (one whose answer was lost becomes a "may already be posted" sync issue, never resent on its own); they get the server's post time. Nextcloud → device: every comment stays with its author and time; other people's comments become read-only. Deleting the board on Nextcloud deletes its comments there with it.
- While offline the change waits like any other.

### Account, sign-in and sign-out

- Launch never shows `LoginScreen`. Home's ••• menu gets **Nextcloud…**, a settings sheet with Sign In (Login Flow v2) or, when signed in, the account name, Sign Out and **Use Demo Server**. The demo server replaces "Try with sample data": it connects the `DemoAdapter` as if it were an account, with its sample lists and boards, and shows the Demo submenu. Disconnecting it removes its lists and boards from the device.
- **New lists and boards** go to Nextcloud while an account is connected, otherwise to the device.
- **Signing in** adds Nextcloud's lists and boards as they are pulled. Device items stay on the device until the user changes their location.
- **Signing out** asks **Remove from This iPhone** or **Keep on This iPhone** for the account's lists and boards. Remove deletes their local rows (warning first if unsent changes would go). Keep turns them into device items: their sync metadata moves to a `formerRemote` record (account identity, remote ref and base), unsent changes stay as local data. Then the app password is revoked as today. Renewing an expired sign-in to the same account resumes; a different account at the same time is a non-goal, so switching means sign out first.
- **Signing back in to the same account after Keep** re-links instead of duplicating (owner decision): a listed container whose remote ref matches a kept item's `formerRemote` is attached to that item, and its rows are reconciled with the remembered bases by the normal three-way merge (conflicts as usual; rows deleted on either side follow the existence cases). Kept items with no match on the server (deleted there meanwhile) stay device items. Signing in to a different account never re-links.
- Credentials stay in SecureStore (`nextcloud.account.v1`).

### UI changes

- Screens bind to `useQuery` selectors instead of controller snapshots. The large per-screen data plumbing (`useHome`, list and board controllers' snapshots, `accountView`) is replaced by selectors plus a small mutation API (`src/data/store/mutations/` per area, keeping the existing pure task actions).
- **Removed:** loading states for local data, `reserved` lists, moving locks and "Moving"/"still moving", per-list and per-board error and refused banners, kept titles (an editor whose list leaves the device keeps its text in the store row it was typed into, or the list survives as a `containerGone` conflict), "Waiting to send" on comments becomes a quiet unsent mark only if the owner later wants it (default: none, the comment simply appears).
- **Kept:** the held mark (`exclamationmark.triangle`) on rows with a conflict or a refused change; read-only for real permissions; pull to refresh (runs a sync pass; on device-only data it does nothing visible).
- **Conflict sheet → "Sync Issues" sheet**, same component family. Sections for conflicts (unchanged) plus: refused changes (Retry / Discard My Change), a list or board gone in the cloud (Keep on This iPhone / Recreate / Discard, with Copy), read-only (Keep on This iPhone / Discard). "Keep on This iPhone" is new and is the default first choice, since the device is now the main copy. The auto-open gate and **Resolve Issues (N)** in Home's ••• stay.

### Conflict catalogue

Numbers stay stable. Changes to record in `docs/conflicts.md`:

- #21–#23, #37: a move is a container-field change in the row's state, merged like a field; #22 and #37 remain `moveClash`.
- #28, #30, #48: gain **Keep on This iPhone**.
- Decision 9 (queued moves locked) is **withdrawn**: rows are never locked.
- Decision 10 carries over as the engine's outcome handling for every backend.
- Decision 11 carries over (full syncs keep every board's columns and cards in the store).
- New: #51 moving a list or board to the device while the cloud changed it since the last pull → `containerDeleteChanged` (Delete Anyway / Keep It on Nextcloud).
- New: #52 re-linking a kept list or board after signing back in: each row is a normal three-way merge against its remembered base (#1–#50 apply).

### Tests, scripts and demo

- New modules are written test-first. Existing tests of the model and merges stay. Controller, queue and account-store tests are replaced by store, engine and adapter tests that keep the same scenarios (the conflict catalogue, lost responses, refusals, crash windows). The UI tests keep the testIDs and are moved onto the store.
- The engine is tested against both memory servers through the `DemoAdapter`, so lost responses and refusals are reproducible.
- `scripts/` integration checks run the store, engine and `NextcloudAdapter` against the real server with the existing scope guards (`testScope.ts`, `deckScope.ts`) and a memory record store.
- The Demo menu (Go Offline/Online, Simulate Cloud Edits, Fail Next Move, Hide a List) stays and must still reach every conflict kind, plus relocation in both directions.

### Data from earlier versions

- **No data import** (owner decision: the app is still in heavy development, so nothing would be lost). `offline-sync`'s `forgor-sync.db` is not read; the first launch deletes it. A stored Nextcloud account in SecureStore still connects at launch and syncs into the new store.
- `main`'s `forgor-local-meta.db` (groups, smart lists, view preferences keyed by list URL and Deck id) is not re-keyed either; it is cleared at first launch and groups are set up again. This follows the same reasoning; say so if those should be carried over.

## Left to the builder

- Exact module names and file splits inside `src/data/store`, `src/data/sync` and `src/data/backends`.
- Selector memoization technique and the `useQuery` hook's shape.
- Batching and debounce details, as long as "stored before sent" holds.
- How the engine schedules containers within a pass (sequential or bounded concurrency).
- The phasing of the rewrite (see below) and which old modules are deleted when.

## Suggested phasing

Each phase ends with jest, tsc and lint green and the app runnable in Expo Go. Signed-in mode may be incomplete between phases 2 and 5 on this branch.

1. Domain model, `LocalStore`, persistence and hydration.
2. UI on the store, device only: launch into Home, no account. The owner can use the app without an account from here.
3. Engine and `NextcloudAdapter` for lists and tasks; `DemoAdapter` for them.
4. Deck boards, columns, cards, labels and comments in the engine and both adapters.
5. Location changes, sign-in and sign-out flows, the Sync Issues sheet.
6. Live scripts, removal of the old controllers, docs (`features.md`, `architecture.md`, `behaviour-rules.md`, `conflicts.md`, `nextcloud-api.md` recovery policy, `CONTRACT.md`, `development.md`), then delete this spec, its plan and the `offline-sync` spec and plan (owner rule).

## Calls made without the owner (check these)

1. With no account the Location row is hidden; new items go to Nextcloud while signed in.
2. One Nextcloud account at a time; the demo server counts as that account.
3. The demo becomes a "Use Demo Server" connection instead of a separate mode, so device data and demo data can sit side by side. Its memory servers persist across restarts until it is disconnected (this reverses `offline-sync`'s "demo data is not persisted"), and disconnecting asks like sign-out.
4. Moving a single reminder or card across locations deletes it at the source without asking.
5. Comments are pulled only for cards whose count changed and for open cards, not for every card. On a move to Nextcloud they are reposted (server post time); on a move to the device all comments are kept, others' read-only.
6. Nothing is imported from earlier versions, including `main`'s groups and view preferences (the owner ruled out importing `offline-sync`'s store; the rest follows the same reasoning).
7. No offline or syncing status line (in line with the latest `offline-sync` commits); problems only reach the Sync Issues sheet.
8. Task ids are local UUIDs; the VTODO UID is data. Each row keeps an opaque `origin` payload so data Forgor doesn't edit survives location round trips.

Decided by the owner during review: moving to the device always deletes from Nextcloud (confirmation, no "keep a copy"); after sign-out Keep, signing back in to the same account re-links kept items instead of showing duplicates; an adapter may implement reminders only, boards only or both; no data is imported from `offline-sync`.

## Carried into later parts (from the part 1–2 final review)

- ~~Part 3: `regroupTasks` costs O(k·N); make it incremental before bulk pulls.~~ Done in part 3.
- ~~Part 3: `Tx` needs `setSync` and `purge`, and an engine put that doesn't bring back a row the user deleted.~~ Done in part 3.
- ~~Part 3: `setTasks` treats a missing task as deleted; diff against the caller's base map or require a fresh `getSnapshot()`.~~ Done in part 3.
- ~~Part 3: a draft given children via indent writes orphans; the deleted "retry moves a waiting root" test returns with the engine.~~ Done in part 3.
- ~~Part 3: stale DemoFaults and controller comments (`memoryStore.ts`, `memoryServer.ts`, `demo/collections.ts`).~~ Done in part 3.
- ~~Part 4: `editTag` with two labels sharing a `tagKey`; `setCommentDraft` on read-only boards; BoardSettings in Home has no alert; comments whose card is missing get no parent check at launch (unreachable, harmless).~~ Done in part 4 (Task 7).
- ~~Part 5: `LocalMeta` loads asynchronously, causing the list and board settings gates and Home's group flicker; load it in `Workspace.start()`.~~ Done in part 5 (Task 2).
- ~~Part 5: local write failures are shown nowhere; route them to Sync Issues. `Root.tsx`'s board-delete `.catch` swallows errors. Corrupt, other-version and orphaned rows are kept forever and the storage notice can't be cleared; Sync Issues should show them and offer to discard.~~ Done in part 5 (Tasks 2 and 6; a device-metadata failure after a board is already deleted still has nothing to show it on).
- ~~Part 5: `discardRefusedEdit` and read-only notices in smart views (moved from part 3).~~ Done in part 5 (Task 7).
- ~~Part 5: restore Archive (now offered only for boards with a sync backend, `BoardSnapshot.archivable`) when archive browsing or sync exists.~~ Done in part 5: sync exists, so Archive shows for boards on a connected account (moving one to the device hides it); device boards still have none until archive browsing exists.
- Part 6: online-first leftovers: Home's tag-edit retry queue, description-draft recovery, `createLocalMeta`/`createAccountStorage`/`openAccountRecords`.
- Part 6: `killAndRelaunch` leaks on early failure; the deck-integration "upcoming: done cards left out" live check; the `listUrls` fallback in saved smart lists; leftover `url` variable names.
- Part 6: the AGENTS.md Purity line, the `Tx` type export, fixtures' `name in ids`, and `ListSession`'s unused `now`; ~~`docs/development.md`'s Demo menu section~~ (done in part 5, Task 8) and sample-data mention, and the archive line in `docs/features.md`.

## Carried into later parts (from the part 3 final review)

- ~~**Part 4, first task (silent loss):** a `moveClash` folds the clash's subtasks, but under "Move to Y" (and under "Keep in X" when the home list already holds the uid) `planClash` returns `along: []`, so `fieldsOf` looks only at the root. A field changed on both sides in a folded subtask is then overwritten without asking, and its `folded` is never cleared (`moves.ts` `planClash`/`fieldsOf`). Give the folded subtasks their own `fields` conflicts on every path, with tests for both choices.~~ Done in part 3b (Task 4): every folded row, on every path, is decided as a merge (a copy or its own `fields` conflict).
- ~~Part 4: `settle` replaces any `held` on a child going along with the new `fields` hold, so a child already held on another conflict loses that hold; `resolveMoveClash` leaves the conflicts it just recorded in the center if the write applying the choice fails (done in part 3b, Task 4); a reminted copy whose source list was deleted here still goes out unchecked (can duplicate if the cloud moved the object to a third list); a transient 5xx drops the candidate (a landed 502/504 followed by another edit to the field gives a conflict with my own edit); `Pass.edit` is unused; double blank lines in `engine.ts` and `holds.ts`.~~ Done in part 4 (Task 7).
- ~~Part 5: `movesOut` can block a list delete indefinitely while a move out is held, refused or bound for another backend, with no conflict on the list; `connect` during an unfinished `disconnect` runs two engines (keep a disconnecting promise); the scheduler ignores `WorkspaceOptions.timers`; a list removed by sync leaves its cached `ListSession`.~~ Done in part 5 (Tasks 1 and 2): a held or refused move out holds the delete behind its own visible conflict; a move to the device or another backend never holds it.
- Part 6: `nc:lists` does no second read in a non-UTC zone (live-scripts rule 8); its cleanup deletes only the first list with the run's name.

## Carried into later parts (from the part 3b final review)

- ~~Part 4: a row waiting on a `moveClash` that is also held on its own conflict (a subtask under the held task, or a folded row held on `fields`) is re-folded on a cloud re-edit, but the held conflict keeps the older cloud value: the question shows a stale "Cloud" and `reviewHolds` may keep a moot hold open. Nothing is overwritten; after the answer a second question or a copy follows. Refresh the held conflict's cloud value in `fold` (the deck moveClash must not copy this pattern).~~ Done in part 4 (Task 7, fixed in `reviewHolds`).
- Part 6 (moved from part 4): the moveClash resolution and Try Again don't lift orphans in their own transaction (cosmetic); a held row that meets a complex clash makes a copy and stays held; a crash between recording folded asks and the choice write leaves an unheld conflict; no test pins `dropUnheld` alone.
- ~~Part 5: the conflict editor's native Menu look (header line, red options, check mark, Copy Text group) needs the phone check in `docs/development.md`.~~ Done in part 5 (Task 8): the Menu rows check in `docs/development.md`.
- ~~Part 6: `docs/development.md`'s "Demo menu", "Status line" and "Conflicts on Go Online" phone checks describe a DemoMenu and Simulate Cloud Edits that no longer exist, and list "an overlapping title" as an editor section although decision 13 now copies on any text clash.~~ Done in part 5 (Task 8).

## Carried into later parts (from part 4)

- ~~**Part 5, first (a regression from part 4's final fix):** Keep Column (#44) loses a card that was moved into the column and then deleted along with it. The card's own DELETE goes out in `pushCards` before `pushColumnDeletes` asks #44, so Keep Column brings the column back without that card. The fix was checked against a scratch copy: in `cards.ts` `sendDelete` and `boards.ts` `cardWorkPending`, skip the card while *either* its local column or its base column is deleted here, and keep the new `purgeColumn` rule. The column's delete then goes first and the card's own DELETE follows on the next pass. Update the two `cardMoves.test.ts` expectations (column DELETE before card DELETE; one more pass in the refused-delete test).~~ Done in part 5 (Task 1).
- ~~Part 5: two lost card creates with the same title can swap their adoption after one of them moves (`cards.ts` `adoptable` takes the first match across the stamped and current columns). Try the stamped column and stamped title first.~~ Done in part 5 (Task 1).
- ~~Part 5: Try Again after a refused change sends nothing: `failed` resets the fields to base, so Try Again acts like Discard. This affects lists and boards. A failed content check before a removal never counts an attempt and never refuses (`lists.ts`, `boards.ts`).~~ Done in part 5 (Task 1): a refusal keeps the typed value; Try Again sends it, Discard My Change rolls it back.
- ~~Part 5: wire the card details sheet to `Workspace.watchComments`, so an open card's comments refresh every pass.~~ Done in part 5 (Task 7).
- ~~Part 5: a `fields` hold made moot by a newer cloud copy (mine equals cloud) stays open, for both tasks and cards. Decide whether Sync Issues releases it.~~ Done in part 5 (Task 1): the engine releases it (decision 12).
- Part 6: `boards.ts` is about 960 lines. Split it, and remove the code duplicated from `lists.ts` (`reconcile`, `failed`, `reviewFields`, `dropConflicts`).
