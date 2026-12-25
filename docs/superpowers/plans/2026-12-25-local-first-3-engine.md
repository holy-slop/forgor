# Local-first part 3: sync engine and Nextcloud lists — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sync device lists and reminders with Nextcloud (CalDAV) and the demo server through a backend-neutral, state-based sync engine, with every edge case of `offline-sync`'s list sync ported.

**Architecture:** Rows in the `LocalStore` carry `SyncMeta` (backend, remote ref, base, tombstone, hold, refusal, lost-response candidates) and an `origin` (the raw ICS). A `SyncEngine` in `src/data/engine/` (pure) runs one pass per connected backend. It pulls the list listing and the contents of changed lists, reconciles each row three ways with the existing merge rules (`model/merge.ts`, `data/taskConflicts.ts`, `data/structure.ts`), records conflicts in the existing `ConflictCenter`, and pushes what is dirty through a `ListsBackend` adapter. The `SyncScheduler` keeps its triggers and backoff and drives the engine. `Workspace.connect(adapter)` wires them. There is no UI in this part: sign-in, the demo server and the Sync Issues sheet are part 5. On the phone the app still runs device-only.

**Tech Stack:** TypeScript, Jest, the existing CalDAV layer (`src/data/caldav`, tsdav), `src/model` codec and merges, `SyncStore`/`WriteBehind`.

**Spec:** `docs/superpowers/specs/2026-12-25-local-first-design.md`. This plan covers its phase 3 ("Engine and `NextcloudAdapter` for lists and tasks; `DemoAdapter` for them") and the part 3 lines of its "Carried into later parts" section. The behaviour to port is catalogued from commit `51e68d8` (the last commit with the old layer). Read old files with `git show 51e68d8:<path>`; the test names cited below are from there.

## Global Constraints

- Expo SDK 58 in Expo Go, iOS 26+, no custom native code, no new dependencies.
- `src/model` and `src/data` have no UI or platform imports (no React, React Native, `@expo/ui`, `expo-*`). The engine and adapters must run in Node (`scripts/`).
- TDD for `src/model` and `src/data`: write the failing test first.
- Every task ends with `npx jest`, `npx tsc --noEmit` and `npx expo lint` passing.
- Tests never touch a real server. They run on the memory fakes `MemoryTodoStore` (`src/data/memoryStore.ts`) and `MemoryListCollections` (`src/data/demo/collections.ts`) with the fault harness `instrument` (`src/data/__tests__/helpers/caldav.ts`).
- Only `scripts/` writes to the real server, only through `scripts/lib/testScope.ts`, and only to lists named "Spike Test…" (AGENTS.md). Never sign the app in to the real server; never start EAS simulators.
- No secrets (server URL, credentials, tokens) in commits, logs, test fixtures or reports. Log lines carry categories (`errorCategory`), never task text, URLs or raw messages.
- Do not update `README.md`.
- **Store before send:** a request goes out only after the change that describes it (the candidate payload, the claimed address) is stored (`LocalStore.stored()` resolved `true`).
- **Never regenerate an existing task's ICS:** updates go through `updateTodoIcs(origin.ics, base, next)` onto the stored or fresh ICS, so unknown properties, `PRIORITY`, alarms and RRULE exceptions survive. `createTodoIcs` only for a task with no origin.
- **Unchanged fields are never written:** a list or task whose local copy equals its base sends nothing.
- `MERGE_ROUNDS = 3` merges per write (`taskConflicts.ts`). A transient failure counts an attempt, and the fifth attempt turns the item `refused` (spec decision 10). Offline and auth failures never count.
- Conflict ids stay `conflictId(owner, key, kind)`. A conflict is recorded in the `ConflictCenter` **before** the row's `held` is stored; a hold whose conflict is missing is released.
- Option ids and labels, exactly: `device` "Keep on This iPhone" (new; it is first wherever it appears), `recreate` "Recreate List", `discard` "Discard", `retry` "Try Again", `keep` "Keep List", `delete` "Delete Anyway". The task options keep their ids and labels in `taskConflicts.ts`.
- Commit messages follow the repo style (imperative sentence, no prefix) and end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **App killed after a write landed but before its answer was stored.** After relaunch the next pass adopts the write: no duplicate task, no second list, no conflict. (Task 5: `adopts a create whose answer was lost across a restart`; Task 4: `adopts a lost MKCALENDAR by its claimed address`.)
2. **An edit made while a pass runs** (between the pull and the push, or while a PUT is out) is never lost or reverted; it goes out in a later pass. (Task 5: `an edit made while its PUT is out is sent next pass`.)
3. **Another client edits the same reminder.** Different fields merge without asking. The same field records a conflict while the local edit stays visible and editable, and resolving it writes the choice. (Task 6: `holds an overlapping edit and keeps it editable`.)
4. **Long offline, many edits, back online.** Each change is sent once: parents before children, children's deletes before nothing that needs them, no revert of anything newer. (Task 5: `sends an offline backlog once, parents first`.)
5. **A list deleted or made read-only in the cloud with unsent changes.** Nothing is dropped silently: `containerGone` or `readOnly` is recorded, and **Keep on This iPhone** turns the list into a device list with every local change. (Task 4: `a list gone in the cloud with pending work is kept on the device`.)

---

## File map

| File | Responsibility | Task |
| --- | --- | --- |
| `src/data/store/types.ts`, `localStore.ts`, `indexes.ts`, `lists.ts`, `listSession.ts` | Sync-aware transaction API, `stored()`, edit source, incremental task index, `setTasks` diff | 1 |
| `src/model/vtodo.ts` | `withUid(ics, uid)` | 2 |
| `src/data/backends/types.ts`, `outcome.ts` | Adapter interface, `WriteResult`, error-to-outcome mapping | 2 |
| `src/data/backends/nextcloud/lists.ts`, `index.ts` | `NextcloudAdapter` lists part over `ListCollections` + `TodoStore` | 2 |
| `src/data/backends/demo.ts` | `DemoAdapter` over the memory fakes | 2 |
| `src/data/sync/scheduler.ts` | Scheduler drives one `SyncTarget` | 3 |
| `src/model/listMerge.ts` | Three-way merge of list fields | 4 |
| `src/data/engine/types.ts` | Engine-side row shapes (`TaskSync`, `ListSync`), `isDirty` helpers | 4 |
| `src/data/engine/engine.ts` | `SyncEngine`: pass orchestration, outcomes, resolvers | 4–7 |
| `src/data/engine/lists.ts` | List containers: listing, create, fields, delete, gone, read-only | 4 |
| `src/data/engine/tasks.ts` | Task reconcile, push, candidates, 412 merges | 5 |
| `src/data/engine/holds.ts` | Task conflicts, structural checks, resolutions | 6 |
| `src/data/engine/moves.ts` | Moves within a backend | 7 |
| `src/data/engine/__tests__/harness.ts` | Test harness: store, center, engine and demo adapter over shared records | 4 |
| `src/data/workspace.ts` | `connect`, `disconnect`, `sync`, `conflicts`, new lists' location, edit kicks, notices | 8 |
| `scripts/lists-integration.ts`, `package.json` | Live check of engine + adapter against "Spike Test" lists | 9 |
| `docs/live-scripts.md`, `docs/architecture.md`, `docs/conflicts.md` | Minimal docs | 9 |

Waves: Tasks 1, 2 and 3 touch disjoint files and may run in parallel. Tasks 4–9 run in order.

---

### Task 1: Store support for sync

**Files:**
- Modify: `src/data/store/types.ts`, `src/data/store/localStore.ts`, `src/data/store/indexes.ts`, `src/data/store/lists.ts`, `src/data/store/listSession.ts`
- Test: `src/data/store/__tests__/localStore.test.ts`, `localStorePersistence.test.ts`, `indexes.test.ts` (create if absent), `lists.test.ts`, `listSession.test.ts`

**Interfaces:**
- Produces:
  - `SyncMeta` gains `seed?: { uid: string; ics: string }`, `acceptedParent?: string` and `attempts?: number`. `remote`, `base` and `uncertain` stay `unknown`, and the engine narrows them.
  - `Tx.raw<K>(table: K, id: string): Row<DataOf<K>> | undefined` includes tombstones.
  - `Tx.putRow<K>(table: K, id: string, row: Row<DataOf<K>>): void` writes data, sync and origin exactly as given.
  - `Tx.setSync(table, id, sync: SyncMeta | undefined): void`, as the existing private `Transaction.setSync`.
  - `Tx.purge(table, id): void` deletes the row outright, tombstone or not.
  - `LocalStore.transact<T>(fn, options?: { source?: 'user' | 'sync' }): T`; the default is `'user'`.
  - `LocalStore.subscribeEdits(listener: () => void): () => void` runs only after a commit whose source is `'user'`.
  - `LocalStore.stored(): Promise<boolean>` resolves `true` once every change so far is on disk, and `false` when the device store fails (the first failed attempt; `WriteBehind.settle()`).
  - Remove `LocalStore.setSync`; callers use `transact(tx => tx.setSync(...), { source: 'sync' })`.

- [ ] **Step 1: Write the failing tests**
  - `raw returns a tombstone that get hides`.
  - `putRow writes data, sync and origin as given, and replaces a tombstone`.
  - `purge deletes a tombstone and its record`: after `persisted()` the key is gone from `records`.
  - `a sync-source transaction does not call subscribeEdits listeners; a user one does`: `subscribe` listeners still run for both.
  - `stored resolves true after a batch is written, false while the store fails`: use a `SyncStore` whose `batch` rejects.
  - `the task index rebuild touches only changed rows`. Spy on `Map.prototype` iteration, or count `tables.tasks` reads, through a test-only counter exported as `__regroupScans`, and assert that one put in a 1,000-task list scans one row, not 1,000. Then `tasksByList` and `taskIdByUid` equal a full rebuild after puts, moves between lists, uid changes and removes.
  - In `listSession.test.ts`: `setTasks leaves a task alone that arrived after the screen's snapshot`. Take the snapshot, store a new task through a `sync` transaction (as a pull would), then dispatch `setTasks` built from the old snapshot with one task renamed. The arrived task is still there, and only the rename is written.
  - `a blank draft that gains a child is stored`. Indent a stored task under the blank draft; the draft is now a stored row, so its child never points at a missing parent.
- [ ] **Step 2: Run them and see them fail.** Run `npx jest src/data/store`. Expected: FAIL (missing methods or wrong behaviour).
- [ ] **Step 3: Implement**
  - `regroupTasks` updates only the uids of the changed rows: remove each before-row's uid from its list's map, then add each after-row. Copy-on-write per touched list, as `regroup` does.
  - `ListSession` keeps the `TaskMap` of its last emitted snapshot. `setTasks` writes only uids that differ between that map and `next`, and deletes only uids that are in that map and missing from `next`. Do this through a new `applyTaskDiff(tx, listId, from, next, skipUid?)` in `lists.ts`, and keep `applyTaskMap` for the callers that own the whole map.
- [ ] **Step 4: Run all checks.** Run `npx jest`, `npx tsc --noEmit` and `npx expo lint`. Expected: PASS.
- [ ] **Step 5: Commit.** Subject: "Give transactions the sync metadata calls the engine needs".

### Task 2: Backend interface, Nextcloud and demo lists adapters

**Files:**
- Modify: `src/model/vtodo.ts` (+ `src/model/__tests__/vtodo.test.ts`)
- Create: `src/data/backends/types.ts`, `src/data/backends/outcome.ts`, `src/data/backends/nextcloud/lists.ts`, `src/data/backends/nextcloud/index.ts`, `src/data/backends/demo.ts`
- Test: `src/data/backends/__tests__/outcome.test.ts`, `nextcloudLists.test.ts`, `demo.test.ts`
- Modify (comments only): `src/data/memoryStore.ts`, `src/data/deck/memoryServer.ts`, `src/data/demo/collections.ts`. Replace the stale `DemoFaults`, controller and account-store wording with what uses them now.

**Interfaces:**
- Produces (`src/data/backends/types.ts`, exactly):

```ts
import type { Task } from '../../model';

export interface BackendAdapter {
  readonly id: string;            // 'nextcloud' | 'demo' | …
  readonly label: string;         // 'Nextcloud' | 'Demo Server'
  readonly lists?: ListsBackend;
  readonly boards?: BoardsBackend;
}

/** Filled in by part 4 (Deck). */
export interface BoardsBackend {
  readonly supports: { comments: boolean; labels: boolean; doneColumns: boolean };
}

export interface ListFields { name: string; color: string; icon?: string; order?: number }
export interface ListRef { href: string }
export interface RemoteList { ref: ListRef; fields: ListFields; readOnly: boolean; token?: string }
export interface TaskAddress { list: string; href: string }          // list = the list's href
export interface TaskRef extends TaskAddress { etag: string }
export interface RemoteTask { ref: TaskRef; task: Task; origin: { ics: string } }

export type Outcome = 'stale' | 'gone' | 'taken' | 'refused' | 'offline' | 'auth' | 'transient';
export type WriteResult<T> = { ok: true; value: T } | { ok: false; outcome: Outcome; message?: string };

export interface ListsBackend {
  readonly supports: { listIcons: boolean; subtasks: boolean; recurrence: boolean };
  /** Reads throw; the engine maps errors with `outcomeOf`. */
  listContainers(): Promise<RemoteList[]>;
  readContents(list: ListRef): Promise<RemoteTask[]>;
  readTask(address: TaskAddress): Promise<RemoteTask | 'gone'>;
  /** A fresh address for a new list, chosen locally (no request). */
  claimList(name: string): ListRef;
  /**
   * MKCALENDAR at `ref`. On "address taken": adopts the list there when `attempt.attempted`
   * (an earlier try at this address may have landed), else claims a new address, awaits
   * `attempt.claim(newRef)` (the engine stores it) and tries there; at most 3 new addresses.
   */
  createList(ref: ListRef, fields: ListFields, attempt: { attempted: boolean; claim(ref: ListRef): Promise<void> }): Promise<WriteResult<RemoteList>>;
  /** `iconRefused`: the server refused the icon (a dead property); the rest was saved. */
  updateList(ref: ListRef, patch: Partial<ListFields>): Promise<WriteResult<RemoteList & { iconRefused?: boolean }>>;
  removeList(ref: ListRef): Promise<WriteResult<void>>;
  /** The address a new task gets (`fresh`: a new file name after a collision). */
  claimTask(list: ListRef, uid: string, fresh?: boolean): TaskAddress;
  createTask(address: TaskAddress, task: Task, origin?: { ics: string }): Promise<WriteResult<RemoteTask>>;
  updateTask(ref: TaskRef, origin: { ics: string }, base: Task, next: Task): Promise<WriteResult<RemoteTask>>;
  removeTask(ref: TaskRef): Promise<WriteResult<void>>;
  moveTask?(ref: TaskRef, to: ListRef): Promise<WriteResult<RemoteTask>>;
}
```

- Also produces:
  - `outcomeOf(error: unknown): Outcome` in `outcome.ts`, through `errorCategory`/`isRefusal`/`isTransient`: offline → `offline`, auth → `auth`, 412 → `stale`, 404 → `gone`, other refusals → `refused`, everything else → `transient`.
  - `createListsBackend(transport: { lists: ListCollections; todos: TodoStore; includeList?: (info: TaskListInfo) => boolean }): ListsBackend` in `nextcloud/lists.ts`.
  - `createNextcloudAdapter(account: NextcloudAccount, options?: { includeList?: … }): BackendAdapter` (`id: 'nextcloud'`, label `'Nextcloud'`, over `createCalDav`).
  - `createDemoAdapter(servers: { lists: MemoryListCollections; todos: MemoryTodoStore }): BackendAdapter` (`id: 'demo'`, label `'Demo Server'`, the same lists part over the memory fakes; no boards part yet).
  - `withUid(ics: string, uid: string): string` in `vtodo.ts` replaces the master VTODO's `UID` and leaves everything else byte for byte.

- [ ] **Step 1: Write the failing tests.** Each uses the memory fakes, with `instrument` for faults.
  - `vtodo`: `withUid replaces only the master UID` (RECURRENCE-ID components keep theirs; the rest is unchanged byte for byte).
  - `outcomeOf maps offline, auth, 412, 404, 403, 500, 429 and unknown errors`.
  - `listContainers maps TaskListInfo to RemoteList and applies includeList`. The `serverDisplayName ?? displayName` name, a missing colour as `''`, a missing order as `undefined`, `ctag` as `token`.
  - `createList at a free address`. `createList adopts a taken address that was attempted`. `createList claims a new address once taken by another list; claim is awaited before the next MKCALENDAR`. `createList gives up after 3 new addresses with refused "No free list address"`. `403 and 507 on create are refused`. `503 on create is transient`.
  - `updateList sends the icon in its own PROPPATCH and reports iconRefused when only that is refused` (old test 'a refused icon (dead property) is dropped quietly').
  - `removeList treats 404 as done`.
  - `createTask PUTs If-None-Match at the claimed file name, from origin via withUid + updateTodoIcs when given`. Assert that an `X-OTHER` property and `PRIORITY` in origin survive.
  - `createTask without an ETag answer GETs the object: same fields ok, other fields stale, GET offline → offline` (old 'a PUT without an ETag ...').
  - `createTask 412: same UID at the URL → stale; another UID → taken; vacant after 412 → up to 2 more PUTs, then transient` (old 'retains a draft through 1|3 disappearing create collisions', 'never adopts a different UID at a colliding create URL').
  - `server 409 on create is refused with its message`.
  - `updateTask writes only the changed properties onto origin with If-Match; an unchanged task sends nothing and returns the same ref`.
  - `updateTask 412 → stale, 404 → gone`.
  - `removeTask: 404 ok, 412 stale`.
  - `moveTask: MOVE Overwrite F to the same file name; missing ETag → GET; 412 taken; 409 refused; 404 gone`.
  - `claimTask(list, uid) is <list>/<uid>.ics; fresh gives a new random stem`.
  - `demo adapter round-trips a list and a task through the memory servers`.
- [ ] **Step 2: Run them and see them fail.** Run `npx jest src/data/backends src/model/__tests__/vtodo.test.ts`.
- [ ] **Step 3: Implement.**
  - The adapter does I/O and wire formats only: no merging, no storing.
  - It maps `TaskListInfo.displayName` ⇄ `ListFields.name`, and parses ICS with `parseTodo`, skipping objects it can't parse (exception-only resources).
  - Write errors become `{ ok: false, outcome: outcomeOf(err), message: errorText(err) }`, except for the special cases the tests pin.
  - Colours go out as the CalDAV layer already formats them.
- [ ] **Step 4: Run all checks.** Run `npx jest`, `npx tsc --noEmit` and `npx expo lint`. Expected: PASS.
- [ ] **Step 5: Commit.** Subject: "Add the backend adapter interface with Nextcloud and demo lists".

### Task 3: Scheduler drives one sync target

**Files:**
- Modify: `src/data/sync/scheduler.ts`, `src/data/sync/__tests__/scheduler.test.ts`

**Interfaces:**
- Produces (replaces `SyncParticipants`, `SyncedBoard`, `BoardListing` and `localSync`):

```ts
export interface SyncTarget {
  /** One pass. Never rejects; reports each failed step (the scheduler logs `sync: <step> failed: <category>` and counts offline). */
  run(options: { full: boolean; edit: boolean }, report: (step: string, error: unknown) => void): Promise<void>;
  /** Work waits after a failure another try may get past: the backoff retries it. */
  stalled?(): boolean;
}
export class SyncScheduler { constructor(target: SyncTarget, connectivity?: Connectivity, options?: SyncOptions); /* start, run, noteEdit, foreground, noteFailure, subscribe, getSnapshot, dispose: unchanged */ }
```

- [ ] **Step 1: Rewrite the scheduler tests against a spy `SyncTarget`.** Keep every trigger, debounce, backoff, join, follow-up and offline-state scenario, and drop only the board- and step-order-specific ones. Add `a step reported offline sets offline and arms the backoff; a later clean pass clears it`.
- [ ] **Step 2: Run them and see them fail.** Run `npx jest src/data/sync/__tests__/scheduler.test.ts`.
- [ ] **Step 3: Implement.** `pass` awaits `ready`, then `target.run({ full, edit }, report)`, then `finish`. `report` does what `step`'s catch did. Update the class comment's run order to "the target's pass (`SyncEngine.run`)".
- [ ] **Step 4: Run all checks.** Run `npx jest`, `npx tsc --noEmit` and `npx expo lint`. Expected: PASS.
- [ ] **Step 5: Commit.** Subject: "Let the sync scheduler drive one sync target".

### Task 4: Engine harness and list containers

**Files:**
- Create: `src/model/listMerge.ts` (+ test), `src/data/engine/types.ts`, `src/data/engine/engine.ts`, `src/data/engine/lists.ts`, `src/data/engine/__tests__/harness.ts`, `src/data/engine/__tests__/lists.test.ts`
- Modify: `src/data/sync/conflicts.ts` (`ConflictOwner` list variant becomes `{ kind: 'list'; id: string }`, with `isOwner`/`ownerKey` to match), `src/features/conflicts/ConflictSheet.tsx` (`owner.id`)

**Interfaces:**
- Consumes: Task 1's `Tx.raw/putRow/setSync/purge`, `transact(…, { source: 'sync' })` and `stored()`; Task 2's `ListsBackend` and `createDemoAdapter`; Task 3's `SyncTarget`.
- Produces:
  - `src/data/engine/types.ts`:

```ts
export interface ListSync extends SyncMeta { remote?: { href: string; token?: string; attempted?: boolean }; base?: ListFields & { readOnly: boolean } }
export interface TaskSync extends SyncMeta { remote?: TaskAddress & { etag?: string; moving?: TaskAddress }; base?: Task; uncertain?: Task[] }
export function listDirty(row: Row<TaskList>): boolean;   // no confirmed remote, tombstone, or a field differing from base
export function taskDirty(row: Row<TaskRecord>, listHref: string | undefined): boolean; // no etag, tombstone, !sameFields(base, task), or remote.list !== listHref
```

  - A confirmed remote has an `etag` (tasks), or a `token` or a successful create (lists). The provisional address of a create is `remote` without an `etag`.
  - `src/model/listMerge.ts`: `mergeListFields(base, mine, cloud): { value: ListFields; conflicts: FieldConflict[] }`. Per field `scalar3`; `color` equal through `sameColor` or both empty; `icon` undefined equals `''`; `order` takes mine whenever mine changed and never conflicts (#27). The field labels are "Name", "Colour" and "Icon".
  - `src/data/engine/engine.ts`:

```ts
export interface EngineOptions {
  store: LocalStore; adapter: BackendAdapter; center: ConflictCenter;
  now?: () => Date; log?: (message: string) => void;
  onNotice?: (listId: string, message: string) => void;
  onListRemoved?: (listId: string) => void;          // the workspace forgets the list's LocalMeta
}
export class SyncEngine implements SyncTarget {
  constructor(options: EngineOptions);
  run(options: { full: boolean; edit: boolean }, report: (step: string, error: unknown) => void): Promise<void>;
  stalled(): boolean;
  /** Registers this engine's resolvers ('collections' and every `list:<id>` of its backend). */
  attach(): () => void;
  dispose(): void;
}
```

  - `harness.ts`:

```ts
export interface Harness {
  records: MemorySyncStore; store: LocalStore; center: ConflictCenter; engine: SyncEngine;
  lists: MemoryListCollections; todos: MemoryTodoStore & CalDavFaults;
  notices: { listId: string; message: string }[];
  pass(options?: { full?: boolean }): Promise<string[]>;     // the reported step failures, as categories
  restart(): Promise<void>;                                  // new store, center and engine over the same records and servers
  listId(name: string): string;                              // the local id of the list with that name
  task(listId: string, title: string): Row<TaskRecord>;      // raw row, tombstones included
  edit(fn: (tx: Tx) => void): void;                          // a user transaction
  cloudTask(listName: string, title: string): { url: string; ics: string } | undefined;
  cloudEdit(listName: string, title: string, change: (ics: string) => string): void;  // another client, via the memory store
  goOffline(): void; goOnline(): void;
}
export function harness(seed?: { lists?: TaskListInfo[]; tasks?: Record<string, string[]> }): Promise<Harness>;
```

- [ ] **Step 1: Write the failing tests** (`lists.test.ts`, `listMerge.test.ts`)
  - `listMerge`: `different fields merge; same field to different values conflicts; same new value is no conflict; order is mine when changed`.
  - `pulls new lists as rows with sync, base and token; a second pass with unchanged tokens reads nothing`. Assert the `todos.calls` count.
  - `a server list without an order gets the next local order as base too, so nothing is written`.
  - `listing changes on a clean list are taken (name, colour, icon, read-only)`.
  - `#26: renamed on both sides records a fields conflict owned by 'collections', and the name is not sent until resolved`. Resolving with `cloud` drops the local name; with `{ text }` it sends that text.
  - `#26: recoloured in the cloud, renamed here: merged, one PROPPATCH with the name only`.
  - `#27: order changed on both sides: local wins, no conflict`.
  - `a list created here goes out once: claimList, attempted stored before MKCALENDAR, confirmed with the server's token`.
  - `adopts a lost MKCALENDAR by its claimed address`. Use `failAfter` on create: the next pass's listing has the claimed href, the row is adopted, and there is no second MKCALENDAR. This also covers the restart variant (Review Focus 1).
  - `a taken address moves the list to the new address the adapter claimed; its tasks are untouched`. List ids are local, so nothing is remapped.
  - `403 on create records readOnly (reason createRefused) with Keep on This iPhone, Try Again, Discard; nothing is resent until Try Again`.
  - `a 503 create is retried by the next pass and counts an attempt; the fifth attempt refuses it`.
  - `a refused PROPPATCH reverts the field to the base and records a refused readOnly conflict`. `507 on PROPPATCH is transient`.
  - `an icon the server refuses stays on the device and is not sent again`: after `iconRefused` the base takes the local icon.
  - `deleting a synced list tombstones it; the pass DELETEs it and purges the list and its task rows; no task DELETEs are sent`.
  - `#29: deleted here while the cloud changed its tasks (token differs and contents differ) records containerDeleteChanged (Delete Anyway, Keep List)`. Delete Anyway deletes without checking; Keep List restores the list and its tasks.
  - `a delete whose token is unchanged goes out without reading the tasks`.
  - `a list deleted on both sides is purged without asking`.
  - `#28: gone in the cloud without pending work: the list and its tasks are removed and onListRemoved is called`.
  - `a list gone in the cloud with pending work is kept on the device` (Review Focus 5). `containerGone` offers Keep on This iPhone, Recreate List and Discard. **Keep on This iPhone** drops `sync` from the list and its tasks, keeps their origin, keeps every local edit and purges unsent deletes. **Recreate List** creates the list again (new claim) and its tasks as creates. **Discard** removes them.
  - `#30: a list turned read-only with pending work records readOnly (becameReadOnly: Keep on This iPhone, Discard)`. Discard reverts the list's dirty tasks to their bases: tombstones come back, unsent creates go. Writable again drops the conflict.
  - `a resolver restored after restart still resolves a list conflict` (`restart`, then `center.resolve`).
  - `a boards-only adapter is skipped by the lists step; a lists-only one never touches boards`. Fake adapters live in the harness.
- [ ] **Step 2: Run them and see them fail.** Run `npx jest src/data/engine src/model/__tests__/listMerge.test.ts`.
- [ ] **Step 3: Implement** `engine.ts` (pass skeleton: if `adapter.lists`, step `lists` = listing pull + container push; later tasks add steps) and `lists.ts`.
  - Every engine write uses `transact(…, { source: 'sync' })`. Before a create, the claimed `remote` (with `attempted: true`) is stored and `stored()` awaited; `false` ends the step as transient.
  - Matching listed containers to rows is by `remote.href`.
  - Outcomes: `offline` and `auth` end the backend's pass through `report`. `transient` counts `attempts`, and at 5 it sets `refused`. `refused` sets `refused` and records the conflict.
  - Conflicts use owner `{ kind: 'collections' }` with object `{ type: 'list', key: listId, title: name, where: 'Lists' }`. They are recorded before any `held` is stored, and `ConflictCenter.update` is used for an unchanged kind.
- [ ] **Step 4: Run all checks.** Run `npx jest`, `npx tsc --noEmit` and `npx expo lint`. Expected: PASS.
- [ ] **Step 5: Commit.** Subject: "Sync lists through the engine: listing, creates, fields, deletes".

### Task 5: Engine reminders: pull, push and lost answers

**Files:**
- Create: `src/data/engine/tasks.ts`, `src/data/engine/__tests__/tasks.test.ts`
- Modify: `src/data/engine/engine.ts`

**Interfaces:**
- Consumes: Task 4's `TaskSync`, `taskDirty`, harness and engine skeleton; `planMerge`, `MERGE_ROUNDS` and `ServerEntry` from `taskConflicts.ts`; `sameFields` from `model/merge`.
- Produces: `reconcileTask(tx, row | undefined, cloud: RemoteTask | 'gone', context): ReconcileResult` (used by Tasks 6 and 7), and the engine step `tasks` after `lists`.

Rules (port of catalogue §2–3; the old test names are given where they exist):

1. **Which lists are read:** every synced list whose listing `token` differs from `remote.token`, whose token is missing, that was never read, that has dirty rows, or all of them on `full`. A failed read leaves `remote.token` unchanged, so the list is read again. After the pull, `remote.token` is set to the listing's token. Our own writes change the token, which costs one more read next pass; accept that.
2. **Matching:** by `remote.href`. For a row without an `etag` (a create not yet confirmed), match by `task.uid` in that list.
3. **Reconcile** (always against the row as it is when the result is applied, never against a copy taken before the request):
   - No row: a new row with `data: { id: newId, listId, task }`, `sync: { backend, remote: ref, base: task }`, `origin`.
   - The etag equals `remote.etag`: the cloud is unchanged, so do nothing.
   - The etag differs, and an `uncertain` candidate has the same fields (`sameFields`) as the cloud task: adopt. Set `remote`, `base` to the cloud task and `origin`, and clear `uncertain`. No merge.
   - The etag differs and the row is clean: take the cloud as data and base.
   - The etag differs and the row is dirty: run `planMerge`, with `base` = `sync.base ?? uncertain.at(-1)`, `local` = the task (undefined for a tombstone), `fresh` = `{ url, etag, ics, task }`, `reason` = the tombstone's reason and `recordable: true`. Apply the plan:
     - `write`: base = fresh, data = merged, still dirty.
     - `settled`: data per the plan (`null` purges the row), plus the notice through `onNotice`.
     - `hold`: Task 6 owns this. Until Task 6 lands, record nothing and leave the row dirty and unsent, with a TODO that names Task 6.
   - Gone from a list that was read in full:
     - a tombstone purges (#16);
     - a clean row purges;
     - a row without an etag but with candidates: drop the candidates and create again;
     - a dirty row: run `planMerge` with `fresh: null` (Task 6 holds it as `editedDeleted`).
     - Skip rows whose `data.listId` points to another list (moves, Task 7).
4. **Push order per list:**
   - Creates and updates by tree depth, parents first.
   - Then deletes, ordered by the number of server ancestors, parents first. A held or refused parent delete holds its subtree's deletes.
   - Skip held rows, refused rows, read-only lists, tombstones of a tombstoned list (Task 4 deletes those), and creates with a blank title (`title.trim() === ''`, never written).
   - Skip children whose parent is an unconfirmed, held or refused create; they wait.
5. **Before each write**, store `uncertain: [...(uncertain ?? []), next]` (for a create, also the claimed `remote` address), then await `stored()`. `false` ends the list's push as transient.
6. **Write outcomes:**
   - `ok`: set `remote = value.ref`, `base = value.task`, `origin = value.origin`, and clear `uncertain`, `attempts` and `refused`. Data is untouched, so an edit made meanwhile stays dirty.
   - `offline` / `auth`: keep the candidates and end the pass.
   - Any other failure: drop this write's candidate.
   - `stale`: `readTask`, reconcile, and write again if still dirty and not held, up to `MERGE_ROUNDS`. After that, leave it dirty with no attempt counted (old 'limits consecutive update 412s and retains the unsaved edit').
   - `gone`: reconcile as gone.
   - `taken` (create): `claimTask(list, uid, true)`, store it, and retry once in this pass; a second `taken` waits for the next pass.
   - `transient`: `attempts + 1`; the fifth makes it `refused`. Stop this list's push and mark the engine stalled.
   - `refused`: `refused: { message, attempts }`; continue with the rest (Task 6 records the list's `readOnly` "refused" conflict).
7. **Deletes:** `removeTask(ref)` with the base etag. A tombstone without an etag but with candidates first reads its claimed address (`readTask`): the same UID → adopt, then delete; another UID or missing → purge without a request (old 'checks an uncertain create before delete').

- [ ] **Step 1: Write the failing tests**
  - `loads the server tasks as rows with base and origin; a second pass with unchanged tokens sends nothing`.
  - `rename: one conditional PUT that changes only SUMMARY`. Assert on the PUT body, using the `todos` log and object.
  - `a PRIORITY set by another client survives an edit`. `preserves a remote recurrence edit alongside a concurrent rename`.
  - `a blank new reminder is never written; once titled it is created once`.
  - `completing a parent with subtasks sends one PUT each, parent first`. `deleting a parent sends one DELETE each, parent first`.
  - `a clean row takes the cloud's edit; a row deleted in the cloud is purged`.
  - `#16: deleted on both sides is done without a request`.
  - `adopts a create whose answer was lost across a restart` (Review Focus 1): `failAfter` on `PUT-new`, then `restart()`, then a pass. One create, no conflict, and the row has the etag.
  - `a crash after an unanswered update continues from the candidate (412 matches it)`.
  - `a delete after a lost update answer matches the candidate and deletes, no conflict`.
  - `checks an uncertain create before delete`.
  - `does not treat a rejected PUT as a candidate`: a 4xx drops it.
  - `an edit made while its PUT is out is sent next pass` (Review Focus 2). Use `gate` on the PUT, edit while gated, then release: the second pass sends the newer title with the new etag.
  - `an edit made between the pull and the push is not reverted by the pull's data`.
  - `merges remote notes with a concurrent rename (#1) and writes onto the fresh ICS with the fresh ETag`.
  - `limits consecutive update 412s to MERGE_ROUNDS and keeps the edit`.
  - `a create colliding with another UID's file name gets a fresh name once, then waits`.
  - `transient failures count; the fifth refuses the row; offline and 401 never count`.
  - `a refused update leaves the edit and lets other rows go out`. `children of a refused create wait; children of a refused update do not`.
  - `sends an offline backlog once, parents first` (Review Focus 4): 20 edits including a new parent with children and a delete, made offline. Back online, one pass sends each request once in a valid order, and a second pass sends nothing.
  - `a list whose read failed is read again even with an unchanged token`.
  - `a read-only list's rows are never pushed`.
- [ ] **Step 2: Run them and see them fail.** Run `npx jest src/data/engine`.
- [ ] **Step 3: Implement** `tasks.ts` and add the `tasks` step to the pass.
- [ ] **Step 4: Run all checks.** Run `npx jest`, `npx tsc --noEmit` and `npx expo lint`. Expected: PASS.
- [ ] **Step 5: Commit.** Subject: "Sync reminders through the engine with lost-answer adoption".

### Task 6: Engine reminder conflicts, structure and refusals

**Files:**
- Create: `src/data/engine/holds.ts`, `src/data/engine/__tests__/holds.test.ts`
- Modify: `src/data/engine/tasks.ts`, `src/data/engine/engine.ts`

**Interfaces:**
- Consumes:
  - From `taskConflicts.ts`: `planMerge`'s `hold` plans, `planStructure`, `planResolution`, `resolutionContext`, `liveFields`, `skippedNotice`.
  - `structuralConflicts` from `structure.ts`.
  - `ConflictCenter.record/update/drop/register`.
- Produces: task conflicts with owner `{ kind: 'list', id: listId }` and object `{ type: 'task', key: uid, title, where: listName }`, plus their resolver.

Rules:
- **Hold:** `await center.record(conflict)` first, then in one sync transaction set `held: conflict.id`, base = fresh and data = the plan's value. If `record` rejects, nothing is held and the row stays dirty; the next pass meets the same case again.
- At pass start, a row whose `held` names a missing conflict is released.
- **Live mine (decision 12):** a held row stays editable. At the end of each pass, `center.update(id, { fields: liveFields(fields, local) })` runs for each held row whose local copy changed since its conflict was recorded or last updated.
- **Structural checks** after each list's pull, while the list has dirty or held rows: run `planStructure({ base, cloud, current, next }, deletedReasons, parentText, seeded, accepted)`.
  - `parentText(uid)` is the `origin.ics` of a parent row this pull is about to purge.
  - When an orphan is held, its `seed` (the parent's uid and ICS) goes into the orphan row's `sync.seed`, which `seeded` reads.
  - `accepted(uid)` reads `sync.acceptedParent`.
  - Hold each result as above (#17, #18, #20). Choosing `mine` on a `parentUid` field stores `acceptedParent` until that row is sent.
- **Resolutions** go through `planResolution(conflict, resolution, resolutionContext(uid, { tasks, server: bases by uid, dirty, seeded }))`. Apply the plan in one transaction, then end the hold:
  - `set`: put the task.
  - `send`: release, and delete the listed children with their subtrees.
  - `remove`: purge.
  - `takeServer`: data = base for the uid and for `also`.
  - `release`.
  - `restoreParent`: a new row for the parent from `sync.seed`, with `origin = { ics: seed.ics }`, no remote and the task from `parseTodo(seed.ics)`.
  - `discard`: purge the create, and move its children as `moves` says.
  - `undefined` throws `Error('Unsupported resolution for a <kind> conflict.')`. On a read-only list, throw `ResolutionRefused(READ_ONLY_LIST)`.
- **Clear (#24):** before deleting a `clear` tombstone that has an open local child, put the task back from its base, with the notice `skippedNotice(title, 'has a new open subtask on the server')`. A 412 on a cleared task that the cloud reopened is settled by `planMerge` with its notice. Both notices go through `onNotice`.
- **Refused rows:** a list with refused rows has one `readOnly` conflict owned by `collections` with `detail.reason: 'refused'`, offering Keep on This iPhone, Try Again and Discard.
  - Try Again clears `refused` and `attempts` on the list's rows.
  - Discard reverts each refused row to its base: a refused create is purged, and its children move up to its parent.
  - The conflict is dropped when no refused row is left.

- [ ] **Step 1: Write the failing tests**, porting `taskListController.merge.test.ts` names at 51e68d8:
  - `#3: non-overlapping title edits merge and are written with the cloud ETag, no conflict or notice`.
  - `holds an overlapping edit and keeps it editable` (Review Focus 3). Assert: a fields conflict exists; the row is `held`; nothing is sent; a later local edit is the conflict's live mine; resolving `cloud` writes the cloud title and ends the hold; resolving `{ text }` writes that text.
  - `a restart keeps the task held; the new engine resolves it`. `a hold whose conflict is missing is released at pass start`.
  - `a conflict that cannot be stored holds nothing; the next pass tries again`.
  - `#14`: `records editedDeleted (restore / accept)`; restore re-creates with `If-None-Match` from the local fields and origin; accept purges.
  - `#15`: `records deletedEdited (delete / keep)`; Delete Anyway deletes the cloud version with the fresh etag; Keep shows the cloud version; `a cloud change of the sort order only lets the delete go through`.
  - `#24`: `a cleared task the cloud reopened is not deleted and a notice says so`; `a user delete of the same is deletedEdited`; `a cleared task with a new open subtask is not deleted`.
  - `#17`: the orphan is held and its subtask waits; Make Top-Level sends the create, then the subtask; Restore Parent re-creates the parent from the seed (unknown properties back), then the child; Discard drops the create and moves its subtask up; the seed survives a restart.
  - `#18`: `deleted here while the cloud added children lists them`; Delete Anyway deletes the new children too; Keep shows the task with its new child.
  - `#19: needs nothing`.
  - `#20`: a cycle records a fields conflict on `parentUid`; `cloud` ends the cycle; `mine` after a restart is sent and not asked again.
  - `refused rows record one readOnly conflict per list; Try Again resends; Discard reverts a refused create and moves its children up`.
  - `a resolution on a read-only list is refused and the conflict stays`.
- [ ] **Step 2: Run them and see them fail.** Run `npx jest src/data/engine`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run all checks.** Run `npx jest`, `npx tsc --noEmit` and `npx expo lint`. Expected: PASS.
- [ ] **Step 5: Commit.** Subject: "Hold reminder conflicts in the engine and resolve them".

### Task 7: Moves within a backend

**Files:**
- Create: `src/data/engine/moves.ts`, `src/data/engine/__tests__/moves.test.ts`
- Modify: `src/data/engine/tasks.ts`, `src/data/engine/engine.ts`

**Interfaces:**
- Consumes: `ListsBackend.moveTask`, `reconcileTask` and the holds.
- Produces: a `moves` stage inside the tasks step. It runs after every synced list of the backend has been pulled, and before field updates.

Rules:
- A row is moving when `data.listId`'s list has a confirmed `remote.href` that differs from `sync.remote.list`, and the row has an etag. If the target list isn't confirmed yet, the move waits.
- Moves go parents first. Before the MOVE, store `remote.moving = { list: targetHref, href: <same file name in target> }` and await `stored()`.
  - `ok`: `remote = value.ref`; clear `moving`. Field changes then go out as a normal update (#21: a cloud edit is merged first, because the pull ran before).
  - `taken` (target file name exists) or a reminted uid (`task.uid !== base.uid`, after `moveTasks` reminted a collision): create in the target from `origin` with `withUid`, then delete the source object.
  - `refused`: `refused` on the row.
  - `gone`: the source object is gone. Look for its UID in the backend's other pulled lists. Found in a third list → `moveClash` (#22, #37), with options `mine` "Move to <target name>" and `cloud` "Keep in <list name>". Not found → `editedDeleted`.
  - `offline`: keep `moving`.
- **Lost MOVE answer:** a row with `moving` whose target pull contains its UID at `moving.href` is adopted there. If the source still has it, the MOVE is retried.
- A row whose source pull lacks it while it is moving is not treated as deleted.
- When pulls show the cloud moved the task to the same target, merge and adopt there.
- `moveClash` resolution: `mine` sets `data.listId` to the target again (another move next pass); `cloud` sets `data.listId` to the list where the cloud has it, and data to the cloud copy.

- [ ] **Step 1: Write the failing tests**, porting the `transfers.test.ts` and `transfers.queue.test.ts` scenarios that still apply:
  - `moves parent first, then descendants; keeps UIDs and RELATED-TO; the moved root is top-level and last in the target` (one MOVE per task, then one PUT for the root's placement).
  - `a subtask moved alone becomes top-level in the target`.
  - `#21: moved here and edited in the cloud: merged, then moved`.
  - `#23: subtasks the cloud added meanwhile move with their parent`: the current subtree at push time.
  - `a lost MOVE answer: the next pass adopts the task in the target; no second MOVE`.
  - `a MOVE that did not land is retried next pass`.
  - `a reminted uid (collision in the target) is a create in the target and a delete in the source; unknown properties survive`.
  - `#22: moved here, moved elsewhere in the cloud: moveClash; mine moves it to my target; cloud keeps it there`.
  - `moved here, deleted in the cloud: editedDeleted; restore creates it in the target`.
  - `a move whose target list is not created yet waits for it`.
  - `a move made offline goes out once online, without locking the row (decision 9 withdrawn)`: edits made meanwhile go out after the move.
- [ ] **Step 2: Run them and see them fail.** Run `npx jest src/data/engine`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run all checks.** Run `npx jest`, `npx tsc --noEmit` and `npx expo lint`. Expected: PASS.
- [ ] **Step 5: Commit.** Subject: "Move reminders between lists of one backend in the engine".

### Task 8: Workspace connects a backend

**Files:**
- Modify: `src/data/workspace.ts`, `src/data/store/lists.ts` (`createList` takes `backend?: string`), `src/data/__tests__/workspace.test.ts`, `src/data/store/__tests__/fixtures.ts` if needed
- Modify: `src/Root.tsx` only if `Workspace`'s constructor signature changes. Root does not connect anything in this part.

**Interfaces:**
- Consumes: `SyncEngine`, `SyncScheduler`, `ConflictCenter`, `BackendAdapter`.
- Produces:

```ts
interface WorkspaceOptions { records; meta; now?; newId?; timers?; connectivity?: Connectivity; log?: (m: string) => void }
class Workspace {
  readonly conflicts: ConflictCenter;                 // over `records` (prefix 'conflict/'), hydrated by start()
  connect(adapter: BackendAdapter): void;             // engine + scheduler; scheduler.start(); one adapter at a time (a second connect throws)
  disconnect(): Promise<void>;                        // stops the scheduler and engine after the running pass; rows keep their sync (part 5 asks Remove/Keep)
  sync(options?: { full?: boolean }): Promise<void>;  // scheduler.run; resolves at once when nothing is connected
  readonly backend?: { id: string; label: string; lists: boolean; boards: boolean };
  // existing API unchanged; createList puts a new list on the connected lists backend (sync: { backend }) else the device
}
```

- [ ] **Step 1: Write the failing tests** (`workspace.test.ts`, with the demo adapter):
  - `connect pulls the demo lists into the store; a user edit triggers a pass (debounced) that sends it`. Use fake timers or `sync()`.
  - `engine transactions do not trigger passes` (`subscribeEdits`).
  - `a new list goes to the connected lists backend; with a boards-only adapter it stays on the device`.
  - `notices reach the list's session` (a `clear` that is skipped shows on `listSession(id).getSnapshot().notice`).
  - `a list removed by sync forgets its LocalMeta` (`onListRemoved` → `meta.removeList`).
  - `conflicts are hydrated by start and resolved after a restart`.
  - `disconnect stops passes; rows keep their sync metadata`.
  - `a device-only workspace (never connected) behaves as before`: the existing tests still pass.
- [ ] **Step 2: Run them and see them fail.** Run `npx jest src/data/__tests__/workspace.test.ts`.
- [ ] **Step 3: Implement.** `onNotice` → `this.existingListSession(listId)?.note(message)`. `start()` hydrates the store, then the conflicts.
- [ ] **Step 4: Run all checks.** Run `npx jest`, `npx tsc --noEmit` and `npx expo lint`. Expected: PASS.
- [ ] **Step 5: Commit.** Subject: "Let the workspace connect a backend and sync it".

### Task 9: Live script and docs

**Files:**
- Create: `scripts/lists-integration.ts`
- Modify: `package.json` (`"nc:lists": "tsx scripts/lists-integration.ts"`, or whatever runner the other `nc:*` entries use), `docs/live-scripts.md`, `docs/architecture.md`, `docs/conflicts.md`, `docs/superpowers/specs/2026-12-25-local-first-design.md` (strike the part 3 lines of "Carried into later parts" that this plan did, and move "read-only notices in smart views" and `discardRefusedEdit` to part 5)

**Interfaces:**
- Consumes: `createListsBackend` with `includeList: info => isTestName(info.serverDisplayName ?? '')`; the transport's `todos` wrapped by `testScopedStore`; list writes checked with `assertTestList`/`assertTestName`; `Workspace` over `MemorySyncStore` with an in-memory `LocalMeta`.

- [ ] **Step 1: Write the script.** It reads credentials the way the other `nc:*` scripts do (`~/.config/nc-tasks-spike/`). It prints only step names and pass/fail. It runs these steps:
  1. Connect, and assert that only "Spike Test…" lists were pulled.
  2. Create the list "Spike Test <timestamp>" through the workspace, sync, and assert it is on the server.
  3. Add a parent with a child, sync, and assert RELATED-TO on the server.
  4. Rename locally while another client (raw `CalDavTodoStore` through `testScopedStore`) edits the notes. Sync, and assert both changes are on the server and there is no conflict.
  5. Edit the same title on both sides, sync, and assert a fields conflict. Resolve `cloud`, sync, and assert the server title.
  6. Move the child to the "Spike Test" list, sync, and assert it is in the target with its UID.
  7. Delete the throwaway list, sync, and assert it is gone (`finally` deletes it if a step failed).
- [ ] **Step 2: Run it.** Only with the owner's standing permission (memory: live scripts authorized). Run `scripts/leak-check.sh` first. The expected output is every step passing. If the server isn't reachable from this machine, report that and leave the script typechecked.
- [ ] **Step 3: Update the docs, minimally.**
  - `live-scripts.md`: the `nc:lists` entry and what it writes.
  - `architecture.md`: an "Engine and adapters" paragraph and the data-layer table rows for `src/data/engine` and `src/data/backends`.
  - `conflicts.md`:
    - #28 and #30 gain Keep on This iPhone;
    - #21–#23 and #37: a move is a field of the row's state;
    - decision 9 is withdrawn;
    - decision 10 applies to every backend.
- [ ] **Step 4: Run all checks.** Run `npx jest`, `npx tsc --noEmit` and `npx expo lint`. Expected: PASS.
- [ ] **Step 5: Commit.** Subject: "Check list sync against the real server and note the engine in the docs".
