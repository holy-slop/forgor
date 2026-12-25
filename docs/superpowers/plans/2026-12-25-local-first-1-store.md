# Local-first, part 1: local store and the device-only app — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every screen reads and writes one local store persisted on the device, and the app launches straight into Home without an account (design phases 1 and 2).

**Architecture:** A pure, in-memory, normalized `LocalStore` (`src/data/store/`) persisted record-per-row through the existing `SyncStore` + `WriteBehind`. Thin per-list and per-board sessions (`ListSession`, `BoardSession`) and a `Workspace` expose it to the UI with the method names the screens already use, minus everything that existed only for network state. Screens are first narrowed to small source interfaces (the old controllers still satisfy them), then Root swaps in the `Workspace`, then the old account runtime and controllers are deleted.

**Tech Stack:** TypeScript, React Native 0.8x / Expo SDK 58 in Expo Go, `@expo/ui` SwiftUI, `expo-sqlite`, Jest.

**Spec:** `docs/superpowers/specs/2026-12-25-local-first-design.md` (read it first; this plan implements its "Suggested phasing" steps 1 and 2). Later phases (engine and adapters, Deck sync, location and accounts, scripts and docs) get their own plans.

Old layer last present at: 51e68d8

## Global Constraints

- Expo SDK 58 in Expo Go, iOS 26+, no custom native code, no new native modules.
- `src/model` and `src/data` have no UI or platform imports (no React, React Native, `@expo/ui`, `expo-*`). Platform code goes in `src/platform/`.
- TDD for `src/model` and `src/data`: write the failing test first.
- Navigation stays `@expo/ui`'s `NavigationStack` in `src/Root.tsx`; no Expo Router, no `src/app/`.
- Before UI work read `docs/ui-preferences.md` and `docs/expo-ui.md`; before changing editing, dates or drafts read `docs/behaviour-rules.md`.
- Every task ends with `npx jest`, `npx tsc --noEmit` and `npx expo lint` passing.
- Test the app in Expo Go only in device-only mode; never sign the app in to the real server; never start EAS simulators.
- No secrets (server URL, credentials, tokens) in commits, logs or test fixtures.
- Do not update `README.md`.
- All entity ids are local opaque strings from `store.newId()` (default `defaultNewUid` from `src/model/tree.ts`), tasks included; a task's VTODO `uid` is data and unique only within its list.
- Records: one per row, key `<table>/<id>`, value `{ data, sync?, origin? }` (the `SyncStore` adds `{ v: 1, value }`). One SQLite file `forgor.db`, namespace `device`.
- No data import: `forgor-sync.db` is deleted at first launch; `forgor-local-meta.db` keys are cleared once (groups and preferences start empty).
- Commit messages follow the repo style (imperative sentence, no prefix) and end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **App killed right after an edit.** The edit is on screen at once and still there after a relaunch; a relaunch never shows an older state. (Task 3: `restores every change once persisted() resolves`.)
2. **An unreadable or future-version record.** Launch still succeeds, the row is skipped, `state.storage` says why, and the record is never overwritten. (Task 3: `skips and keeps a corrupt record`.)
3. **Moving a subtree into a list that already has one of its UIDs.** Nothing is overwritten: the colliding task gets a new UID and its children follow it. (Task 4: `remints colliding uids when moving a subtree`.)
4. **Deleting a list, board or column.** Its tasks, cards, labels, comments and drafts go with it, its groups and preferences are cleaned, and nothing reappears after a relaunch. (Tasks 4, 6, 8: the `cascades` tests.)
5. **Renaming a tag everywhere onto a name a board already has.** The labels merge into one; cards that carried both end up with one; reminders' tags merge by `tagKey`. (Task 8: `editTag merges into an existing label`.)

---

## File Structure

| Path | Responsibility |
| --- | --- |
| `src/model/entities.ts` | Backend-neutral entity types (`TaskList`, `TaskRecord`, `Board`, `Column`, `Card`, `Label`, `Comment`) |
| `src/data/store/types.ts` | `Row`, `SyncMeta`, `Draft`, `Tables`, `TableName`, `Indexes`, `StoreState`, `Tx` |
| `src/data/store/indexes.ts` | Pure index maintenance for changed rows |
| `src/data/store/localStore.ts` | `LocalStore`: state, `transact`, subscribe, hydrate, persistence |
| `src/data/store/lists.ts` | List and task mutations (pure functions over a `Tx`) |
| `src/data/store/boards.ts` | Board, column, card, label, comment and draft mutations |
| `src/data/store/listSession.ts` | `ListSession`: one list's UI state over the store, driven by the model reducer |
| `src/data/store/boardSession.ts` | `BoardSession`: one board's view and edit API |
| `src/data/store/selectors.ts` | Memoized derived views (lists, list tasks, boards, due cards, legacy list infos) |
| `src/data/workspace.ts` | `Workspace`: store + `LocalMeta` + sessions + cross-container operations |
| `src/data/store/__tests__/fixtures.ts` | `makeWorkspace(seed)` and seed helpers for data and UI tests |
| `src/data/deck/order.ts` | Generalized to string or number ids |
| `src/ui/useQuery.ts`, `src/ui/WorkspaceContext.tsx` | React bindings |
| `src/features/sources.ts` | Narrow interfaces the screens consume (`ListSource`, `AccountSource`) |
| `src/platform/legacyData.ts` | One-time removal of the old databases |

---

### Task 1: Entity types

**Files:**
- Create: `src/model/entities.ts`
- Modify: `src/model/index.ts` (export it)
- Test: `src/model/__tests__/entities.test.ts`

**Interfaces:**
- Produces:
```ts
export interface TaskList { id: string; name: string; color: string; icon?: string; order: number; readOnly: boolean }
export interface TaskRecord { id: string; listId: string; task: Task }
export interface Board { id: string; title: string; color: string; archived: boolean; canManage: boolean; canEdit: boolean }
export interface Column { id: string; boardId: string; title: string; order: number; isDoneColumn?: boolean }
export interface Card { id: string; boardId: string; columnId: string; title: string; description: string; order: number;
  due: string | null; done: string | null; archived: boolean; labelIds: string[]; createdAt: string }
export interface Label { id: string; boardId: string; title: string; color: string }
export interface Comment { id: string; cardId: string; message: string; author: string; createdAt: string; mine: boolean }
export function compareById(a: { id: string | number }, b: { id: string | number }): number
```
`Card.due` uses `src/model/due.ts`'s format, `done` is an ISO instant (as `DeckCard`). `compareById` orders numbers numerically, strings by code unit, and numbers before strings.

- [ ] **Step 1: Write the failing test** `compareById orders numbers numerically and strings by code unit`: `[{id:'b'},{id:10},{id:'a'},{id:2}].sort(compareById)` gives ids `[2, 10, 'a', 'b']`.
- [ ] **Step 2: Run** `npx jest src/model/__tests__/entities.test.ts` → FAIL (module not found).
- [ ] **Step 3: Implement** the types and `compareById` in `src/model/entities.ts`, export from `src/model/index.ts`.
- [ ] **Step 4: Run** the test → PASS; `npx tsc --noEmit` → no errors.
- [ ] **Step 5: Commit** `Add backend-neutral entity types`.

### Task 2: LocalStore core (state, transactions, indexes)

**Files:**
- Create: `src/data/store/types.ts`, `src/data/store/indexes.ts`, `src/data/store/localStore.ts`
- Test: `src/data/store/__tests__/localStore.test.ts`

**Interfaces:**
- Consumes: Task 1 types; `TaskMap` from `src/model`.
- Produces (`types.ts`):
```ts
export interface SyncMeta { backend: string; remote?: unknown; base?: unknown; deleted?: { reason: 'user' | 'clear' };
  held?: string; refused?: { message: string; attempts: number }; uncertain?: unknown[]; sent?: { at: string; known: string[] } }
export interface Row<T> { data: T; sync?: SyncMeta; origin?: unknown }
export interface Draft { key: string; text: string; rev: number; original?: string; plain?: boolean } // 'comment:<cardId>' | 'description:<cardId>'
export interface Tables { lists: ReadonlyMap<string, Row<TaskList>>; tasks: ReadonlyMap<string, Row<TaskRecord>>;
  boards: ReadonlyMap<string, Row<Board>>; columns: ReadonlyMap<string, Row<Column>>; cards: ReadonlyMap<string, Row<Card>>;
  labels: ReadonlyMap<string, Row<Label>>; comments: ReadonlyMap<string, Row<Comment>>; drafts: ReadonlyMap<string, Row<Draft>> }
export type TableName = keyof Tables;
export type DataOf<K extends TableName> = Tables[K] extends ReadonlyMap<string, Row<infer T>> ? T : never;
export interface Indexes {
  tasksByList: ReadonlyMap<string, TaskMap>;                          // keyed by uid inside a list
  taskIdByUid: ReadonlyMap<string, ReadonlyMap<string, string>>;      // listId -> uid -> row id
  columnsByBoard: ReadonlyMap<string, readonly Column[]>;            // sorted by order, then id
  cardsByColumn: ReadonlyMap<string, readonly Card[]>;               // non-archived, sorted by order, then id
  labelsByBoard: ReadonlyMap<string, readonly Label[]>;
  commentsByCard: ReadonlyMap<string, readonly Comment[]>;           // by createdAt
}
export interface StoreState { tables: Tables; index: Indexes; storage?: string }
export interface Tx {
  get<K extends TableName>(table: K, id: string): Row<DataOf<K>> | undefined; // tombstones hidden
  put<K extends TableName>(table: K, id: string, data: DataOf<K>): void;       // keeps the row's sync and origin
  remove(table: TableName, id: string, reason?: 'user' | 'clear'): void;       // tombstone if row.sync, else delete
  state(): StoreState;                                                          // includes this tx's changes
  newId(): string;
}
```
- Produces (`localStore.ts`):
```ts
export interface LocalStoreOptions { timers?: Timers; newId?: () => string }
export class LocalStore {
  constructor(records: SyncStore, options?: LocalStoreOptions);
  getState: () => StoreState;
  subscribe: (listener: () => void) => () => void;
  transact<T>(fn: (tx: Tx) => T): T;
  newId(): string;
  hydrate(): Promise<void>;    // Task 3
  persisted(): Promise<void>;  // Task 3
  dispose(): void;
}
```
Tables are copy-on-write: a transaction copies only the maps it changes, so unchanged tables and index entries keep their identity (selectors rely on it). Rows tombstoned via `sync.deleted` stay in `tables` but are left out of every index and hidden by `tx.get`. A throwing `fn` leaves state and subscribers untouched. Subscribers are called once per transaction that changed something.

- [ ] **Step 1: Write the failing tests:**
  - `transact puts rows and indexes tasks by list and uid`: put list `L` and two `TaskRecord`s with uids `u1`,`u2` in `L` → `getState().index.tasksByList.get('L')` has keys `['u1','u2']`; `taskIdByUid.get('L').get('u1')` is the row id.
  - `notifies once per changing transaction and not for an empty one`.
  - `keeps the identity of untouched tables and index entries`: after a card change, `state.tables.lists` and `index.tasksByList` are `===` to before.
  - `rolls back a throwing transaction`: state `===` before, no notification.
  - `remove deletes a local row and tombstones a synced one`: put two cards, give one a `sync` with `store.setSync('cards', id, { backend: 'test' })`, remove both → the local card is absent from `tables.cards`; the synced one is still in `tables.cards` with `sync.deleted` = `{ reason: 'user' }`, `tx.get` returns `undefined` for it, and it is gone from `cardsByColumn`.
  - `cardsByColumn leaves archived cards out and sorts by order then id`.
- [ ] **Step 2: Run** `npx jest src/data/store` → FAIL.
- [ ] **Step 3: Implement** `types.ts`, `indexes.ts` (`updateIndexes(prev: Indexes, tables: Tables, changed: ReadonlyMap<TableName, ReadonlySet<string>>, before: Tables): Indexes`, recomputing only the affected lists, boards, columns and cards) and `localStore.ts` (also `setSync(table, id, sync: SyncMeta | undefined): void`, internal).
- [ ] **Step 4: Run** the tests → PASS.
- [ ] **Step 5: Commit** `Add the local store's state, transactions and indexes`.

### Task 3: Persistence and hydration

**Files:**
- Modify: `src/data/store/localStore.ts`
- Test: `src/data/store/__tests__/localStorePersistence.test.ts`

**Interfaces:**
- Consumes: `SyncStore`, `MemorySyncStore`, `decodeScanned`/`ScanOptions.onCorrupt` (`src/data/sync/store.ts`), `WriteBehind`, `Timers` (`src/data/sync/writeBehind.ts`).
- Produces: `hydrate()`, `persisted()`, `state.storage` behaviour below.

Each changed row is marked on a `WriteBehind` with token `<table>/<id>`; `build` turns tokens into puts of `{ data, sync, origin }` or deletes for rows no longer present. `hydrate()` scans each table prefix, ignores records of another version (as `decodeRecord` does), and for a corrupt record keeps its key in a `corrupt` set: the row is absent, `state.storage = "Some saved items couldn't be read."`, and a later write never puts or deletes that key. `hydrate` builds the indexes once and notifies once. A failed batch sets `state.storage = "Couldn't save changes on this iPhone. Retrying…"` until the next success (WriteBehind's `onFailure`).

- [ ] **Step 1: Write the failing tests** (all over a `MemorySyncStore`):
  - `restores every change once persisted() resolves`: transact list + task + card + draft, `await persisted()`, new `LocalStore` over the same records, `await hydrate()` → equal `tables` contents and indexes.
  - `writes one batch per transaction burst`: spy `records.batch`; three synchronous transactions → one call.
  - `deletes the record of a removed local row` and `keeps the record of a tombstoned synced row with sync.deleted`.
  - `skips and keeps a corrupt record`: a `SyncStore` stub (wrapping `MemorySyncStore`) whose `scan('cards/')` calls `options.onCorrupt('cards/x')` → hydrate resolves, `getState().storage` is the text above, no card `x`; then `transact` removing `x` → no delete of `cards/x` reaches `batch`.
  - `reports a failed save and clears it after a retry succeeds` (fake `Timers`, a `batch` that rejects once).
- [ ] **Step 2: Run** `npx jest src/data/store` → FAIL.
- [ ] **Step 3: Implement** in `localStore.ts`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `Persist the local store row by row and restore it at launch`.

### Task 4: List and task mutations

**Files:**
- Create: `src/data/store/lists.ts`
- Test: `src/data/store/__tests__/lists.test.ts`

**Interfaces:**
- Consumes: `Tx`, `TaskMap`, `Task`, `tagKey`, `retagTasks` (`src/model/tags.ts`), tree helpers (`src/model/tree.ts`: descendants, `appendChild`).
- Produces:
```ts
export function createList(tx: Tx, input: { name: string; color: string; icon?: string }): string; // order: max + 1
export function updateList(tx: Tx, id: string, patch: Partial<Pick<TaskList, 'name' | 'color' | 'icon' | 'order'>>): void;
export function reorderLists(tx: Tx, ids: readonly string[]): void;   // order = index
export function deleteList(tx: Tx, id: string): void;                 // cascades its tasks
export function applyTaskMap(tx: Tx, listId: string, next: TaskMap, skipUid?: string): void; // diff vs index; skipUid = an unsaved draft
export function updateTask(tx: Tx, listId: string, uid: string, patch: Partial<Task>): boolean; // false if missing
export function deleteTasks(tx: Tx, listId: string, uids: readonly string[], reason: 'user' | 'clear'): string[]; // + descendants; returns removed uids
export function moveTasks(tx: Tx, fromListId: string, uid: string, toListId: string): { uid: string }; // subtree, appended at the end of the target's top level
export function retagAllTasks(tx: Tx, from: string, to: string | null): number;      // tasks changed
```
`moveTasks` keeps row ids (the rows' `listId` changes), detaches the root from its parent, places it after the target's last top-level task (`SORT_ORDER_STEP`), and gives any task whose `uid` already exists in the target a new uid (`tx.newId()`), rewriting its children's `parentUid`.

- [ ] **Step 1: Write the failing tests:**
  - `applyTaskMap writes only changed tasks and skips the draft`: next map with one renamed task, one new task, one removed, plus draft uid `d` passed as `skipUid` → one put for the rename, one put for the new task, one remove, no row for `d`.
  - `deleteTasks removes descendants` (parent `p` with child `c` → both removed, returns `['p','c']` in any order).
  - `deleteList cascades`: list with two tasks → list and both task rows gone; `tasksByList` has no entry.
  - `remints colliding uids when moving a subtree`: source has `a` with child `b`; target already has a task with uid `a` → moved root has a new uid `≠ 'a'`, `b.parentUid` is that new uid, target's original `a` unchanged, root has no `parentUid` and the largest top-level `sortOrder` in the target.
  - `retagAllTasks merges by tagKey`: tasks tagged `['Work','work']`/`['Home']`, rename `work`→`Home` → first becomes `['Home']`, count 1 (second already had it and isn't changed).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** `src/data/store/lists.ts`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `Add list and task mutations to the local store`.

### Task 5: ListSession

**Files:**
- Create: `src/data/store/listSession.ts`
- Test: `src/data/store/__tests__/listSession.test.ts`

**Interfaces:**
- Consumes: `LocalStore`, Task 4 functions, `reducer`, `initialState`, `State`, `Action` (`src/model/reducer.ts`).
- Produces:
```ts
export interface ListSnapshot { ui: State; readOnly: boolean; notice?: string; noticeId?: number;
  refusedEdit?: Extract<Action, { title: string }> }
export const READ_ONLY_NOTICE = 'This list is read-only.';
export class ListSession {
  constructor(store: LocalStore, readonly listUrl: string, now?: () => string); // listUrl holds the list id until Task 12
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => ListSnapshot;          // stable identity until the list's tasks or the session's UI state change
  dispatch: (action: Action) => boolean;    // false when refused (read-only, or the list is gone)
  clearNotice(id?: number): void;
  note(message: string): void;
  deleteTasks(uids: readonly string[], reason: 'user' | 'clear'): boolean;
  dispose(): void;
}
```
The session keeps `collapsed`, `showCompleted`, `editingUid` and `draftUid` itself; `ui.tasks` is the store's `tasksByList` entry plus the draft task while it is blank. `dispatch` runs `reducer` on the composed state, then `applyTaskMap(tx, listId, next.tasks, next.draftUid)` in one transaction and keeps the UI fields. `'load'` and `'setTasks'` are not meaningful here and are ignored (return `false`). A refused title action sets `refusedEdit` and a notice.

- [ ] **Step 1: Write the failing tests:**
  - `addAtEnd keeps the blank draft out of the store until it gets a title`: dispatch `addAtEnd` → `ui.draftUid` set, store has no row for it; dispatch `rename` with a title → row exists, `draftUid` undefined.
  - `setCompleted, indent and flatMove persist through the store` (each visible in a second `ListSession` on the same store).
  - `a read-only list refuses edits with a notice`: list `readOnly: true`, dispatch `rename` → `false`, `notice === READ_ONLY_NOTICE`, `refusedEdit.title` is the typed title, store unchanged.
  - `getSnapshot keeps its identity when another list changes`.
  - `collapse and showCompleted stay per session and never reach the records`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** `src/data/store/listSession.ts`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `Add the list session over the local store`.

### Task 6: Board mutations

**Files:**
- Modify: `src/data/deck/order.ts` (ids `string | number`; ties by `compareById`)
- Create: `src/data/store/boards.ts`
- Test: `src/data/store/__tests__/boards.test.ts`; existing `src/data/deck/__tests__/order*.test.ts` keep passing

**Interfaces:**
- Consumes: `Tx`, `reorderValues`, `nextOrder`, `endIndex`, `moveInList` (now generic: `Ordered = { id: string | number; order: number }`), `tagKey`.
- Produces:
```ts
export function createBoard(tx: Tx, input: { title: string; color: string }): string;
export function updateBoard(tx: Tx, id: string, edit: { title?: string; color?: string; archived?: boolean }): void;
export function deleteBoard(tx: Tx, id: string): void;           // cascades columns, cards, labels, comments, drafts
export function createColumn(tx: Tx, boardId: string, title: string): string;   // order: nextOrder
export function renameColumn(tx: Tx, id: string, title: string): void;
export function moveColumn(tx: Tx, id: string, toIndex: number): void;          // rewrites orders 0..n-1
export function deleteColumn(tx: Tx, id: string): void;                         // cascades its cards
export function createCard(tx: Tx, columnId: string, title: string, fields?: { description?: string; due?: string | null }, now?: string): string;
export function updateCard(tx: Tx, id: string, patch: Partial<Pick<Card, 'title' | 'description' | 'due' | 'labelIds'>>): void;
export function setCardDone(tx: Tx, id: string, done: string | null): void;
export function archiveCard(tx: Tx, id: string): void;
export function deleteCard(tx: Tx, id: string): void;                           // cascades comments and drafts
export function moveCard(tx: Tx, id: string, columnId: string, index: number): void; // reorderValues on the target column
export function createLabel(tx: Tx, boardId: string, title: string, color: string): string; // existing tagKey match → its id
export function updateLabel(tx: Tx, id: string, edit: { title?: string; color?: string }): void; // renaming onto another label's tagKey merges into it
export function deleteLabel(tx: Tx, id: string): void;                          // removed from every card
export function addComment(tx: Tx, cardId: string, message: string, now: string): string; // author '', mine true
export function editComment(tx: Tx, id: string, message: string): void;
export function deleteComment(tx: Tx, id: string): void;
export function setDraft(tx: Tx, key: string, draft: Omit<Draft, 'key' | 'rev'> | null): void; // rev increments; null deletes
```
Device boards start with no columns (as a new Deck board); the board screen's existing empty state handles that.

- [ ] **Step 1: Write the failing tests:**
  - `moveCard reorders like Deck`: column with cards orders `[0,1,2]`, move the last to index 0 → orders follow `reorderValues` (moved card `0`, others `1,2`), and a cross-column move keeps the source's values.
  - `cascades`: `deleteBoard` removes its columns, cards, labels, comments and `comment:`/`description:` drafts; `deleteColumn` removes only its cards and their comments.
  - `createLabel returns the existing label for the same tagKey`.
  - `updateLabel onto another label's name merges`: labels `A`,`B`; card1 has both, card2 has `A`; rename `A`→`b` → one label (`B`'s id) remains, card1 `labelIds` = `[B]`, card2 = `[B]`.
  - `deleteLabel removes it from cards`.
  - `setDraft increments rev and null deletes`.
  - Existing order tests still pass with numeric ids; add `byOrder breaks ties by id for string ids`.
- [ ] **Step 2: Run** `npx jest src/data/store src/data/deck/__tests__` → FAIL.
- [ ] **Step 3: Implement** the generic `order.ts` and `src/data/store/boards.ts`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `Add board, column, card, tag and comment mutations to the local store`.

### Task 7: BoardSession

**Files:**
- Create: `src/data/store/boardSession.ts`
- Test: `src/data/store/__tests__/boardSession.test.ts`

**Interfaces:**
- Consumes: `LocalStore`, Task 6 functions.
- Produces:
```ts
export interface ColumnView extends Column { cards: readonly Card[] }
export interface BoardSnapshot { board: Board; columns: readonly ColumnView[]; labels: readonly Label[];
  removed?: 'deleted' | 'archived'; notice?: string; noticeId?: number; recoveredTitle?: string }
export interface CardEdit { title?: string; description?: string; due?: string | null }
export type CommentChange = { kind: 'add'; message: string } | { kind: 'edit'; id: string; message: string } | { kind: 'delete'; id: string };
export interface DescriptionDraft { original: string; markdown: string; plain: boolean }
export class BoardSession {
  constructor(store: LocalStore, readonly boardId: string, now?: () => string);
  subscribe; getSnapshot: () => BoardSnapshot;    // the last known board stays in `board` with `removed` set after delete/archive
  card(id: string): Card | undefined; cardsOf(columnId: string): readonly Card[];
  createCard(columnId: string, title: string, fields?: Pick<CardEdit, 'description' | 'due'>): string;
  updateCard(cardId: string, patch: CardEdit): void; setDone(cardId: string, done: boolean): void;
  archiveCard(cardId: string): void; deleteCard(cardId: string): void;
  moveCard(cardId: string, columnId: string, index: number): void; moveCardToColumnEnd(cardId: string, columnId: string): void;
  createColumn(title: string): string; renameColumn(id: string, title: string): void;
  deleteColumn(id: string): void; moveColumn(id: string, toIndex: number): void;
  updateBoard(edit: { title?: string; color?: string }): void; archiveBoard(): void; deleteBoard(): void;
  createLabel(title: string, color: string): string; updateLabel(id: string, edit: { title?: string; color?: string }): void;
  deleteLabel(id: string): void; assignLabel(cardId: string, labelId: string): void; unassignLabel(cardId: string, labelId: string): void;
  comments(cardId: string): readonly Comment[]; writeComment(cardId: string, change: CommentChange): void;
  commentDraft(cardId: string): string; setCommentDraft(cardId: string, text: string): void;
  descriptionDraft(cardId: string): DescriptionDraft | undefined;
  saveDescription(cardId: string, draft: DescriptionDraft): void; discardDescription(cardId: string): void;
  recoverTitle(title: string): void; clearRecoveredTitle(): void; clearNotice(id?: number): void; dispose(): void;
}
```
Edits on a board with `canEdit === false` (cards) or `canManage === false` (columns, labels, board) are refused with the notice `"This board is read-only."` and change nothing.

- [ ] **Step 1: Write the failing tests:** `getSnapshot lists columns in order with their open cards`; `setDone writes now() as done and clears it`; `deleteBoard keeps the last board with removed 'deleted'`; `writeComment add, edit and delete`; `the comment draft survives a new session on the same store` (after `persisted()` and rehydrate); `a read-only board refuses card edits with a notice`; `snapshot identity is stable when another board changes`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** `src/data/store/boardSession.ts`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `Add the board session over the local store`.

### Task 8: Selectors, Workspace and fixtures

**Files:**
- Create: `src/data/store/selectors.ts`, `src/data/workspace.ts`, `src/data/store/__tests__/fixtures.ts`
- Modify: `src/model/queries.ts` (`DeckDue.cardId: string | number` until Task 12), `src/data/local/index.ts` (`getBoardPrefs`, `setBoardPrefs`, `forgetBoard` and `moveBoardPrefs` take `string | number` ids; `BoardPrefs.currentStackId?: number | string` until Task 12)
- Test: `src/data/store/__tests__/selectors.test.ts`, `src/data/__tests__/workspace.test.ts`

**Interfaces:**
- Consumes: everything above; `LocalMeta`; `ListTask` (`src/model/queryItems.ts`); `TaskListInfo` (`src/data/caldav`).
- Produces (`selectors.ts`, each memoized on the identity of the tables it reads):
```ts
export function selectLists(state: StoreState): readonly TaskList[];          // by order, then name
export function selectListInfos(state: StoreState): readonly TaskListInfo[];  // legacy shape { url: id, displayName: name, color, icon, order, readOnly }; removed in Task 12
export function selectListTasks(state: StoreState): readonly ListTask[];      // { listUrl: listId, task }
export function selectBoards(state: StoreState): readonly Board[];            // not archived, by title
export interface DueCard { kind: 'deckCard'; boardId: string; boardTitle: string; cardId: string; columnId: string; title: string; due: string; done: string | null }
export function selectDueCards(state: StoreState): readonly DueCard[];        // open boards, not archived cards with a due
```
- Produces (`workspace.ts`):
```ts
export interface WorkspaceOptions { records: SyncStore; meta: LocalMeta; now?: () => string; newId?: () => string; timers?: Timers }
export class Workspace {
  readonly store: LocalStore; readonly meta: LocalMeta;
  constructor(options: WorkspaceOptions);
  start(): Promise<void>;                                   // hydrate
  listSession(listId: string): ListSession;                 // one per id, kept until dispose
  boardSession(boardId: string): BoardSession;
  createList(input: { name: string; color: string; icon?: string }): string;
  updateList(id: string, patch: Partial<Pick<TaskList, 'name' | 'color' | 'icon' | 'order'>>): void;
  reorderLists(ids: readonly string[]): void;
  deleteList(id: string): Promise<void>;                    // store + meta.removeList(id) + groups
  createBoard(input: { title: string; color: string }): string;
  deleteBoard(id: string): Promise<void>;                   // store + meta.forgetBoard(id)
  task(listId: string, uid: string): Task | undefined;
  moveTask(fromListId: string, uid: string, toListId: string): { uid: string };
  editTag(from: string, to: string | null): { changed: number }; // tasks + labels on every manageable board, one transaction; meta.renameRecentTag
  persisted(): Promise<void>;
  dispose(): void;
}
```
- Produces (`fixtures.ts`): `makeWorkspace(seed?: { lists?: Array<{ name: string; tasks?: Array<Partial<Task> & { title: string }> }>; boards?: Array<{ title: string; columns?: Array<{ title: string; cards?: Array<Partial<Card> & { title: string }> }>; labels?: Array<{ title: string; color: string }> }> }, options?: Partial<WorkspaceOptions>): Promise<{ workspace: Workspace; ids: Record<string, string> }>`, ids keyed by name or title, over `MemorySyncStore` and `new LocalMeta(new MemoryKeyValueStore())`, with a fixed `now` and sequential `newId` (`id1`, `id2`, …).

- [ ] **Step 1: Write the failing tests:**
  - `selectDueCards skips archived cards and archived boards and carries the board title`.
  - `selectListTasks keeps identity when only boards change`.
  - `deleteList cascades to groups and preferences`: group containing the list id; after `deleteList` the group no longer lists it, `meta.getListPrefs(id)` is the default.
  - `editTag merges into an existing label`: board labels `Urgent`, `urgent!`→ rename `urgent!` to `Urgent`: one label left, cards carry it once; a reminder tagged `urgent!` becomes `Urgent`; returns `changed` = reminders + cards changed.
  - `editTag with null removes the tag from reminders and the label from boards`.
  - `moveTask returns the new uid when it collides`.
  - `makeWorkspace seeds lists, tasks, boards, columns, cards and labels`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** the three files and the two temporary type widenings.
- [ ] **Step 4: Run** → PASS; full `npx jest`, `npx tsc --noEmit`, `npx expo lint` → green (old code untouched apart from the widenings).
- [ ] **Step 5: Commit** `Add the workspace, its selectors and test fixtures`.

### Task 9: Narrow the task-list screens to `ListSource` and drop their sync UI

**Files:**
- Create: `src/features/sources.ts`
- Modify: `src/features/tasks/**` (`TaskListScreen.tsx`, `ListPanel.tsx`, `TaskRow*.tsx`, `listLogic.ts`, `useListMeta.ts`, `useKeyboardHandoff.ts`, `useTypedTitles.ts`, `useRowActions.ts`, `list/*`, `details/session.ts`, `details/TaskDetailsSheet.tsx`), `src/Root.tsx` (types only)
- Delete: `src/features/tasks/list/ListBanners.tsx`, `list/KeptRows.tsx`, `list/UnavailableList.tsx` and their tests (Home's `KeptSheet.tsx` goes in Task 10, with Home's kept-lists row); tests that only cover sync UI (`syncFailures.test.tsx`, `heldRow.test.tsx` and any `__tests__` asserting `refused`, `kept`, `storage`, `reserved`, `movingTo`, `STILL_MOVING` or `refresh`/`retry` banners)
- Test: the remaining `src/features/tasks/**/__tests__` (adapted), `src/features/__tests__/sources.test.ts`

**Interfaces:**
- Produces (`src/features/sources.ts`):
```ts
export interface ListSource {     // ListSession and TaskListController both satisfy it
  readonly listUrl: string;
  subscribe(listener: () => void): () => void;
  getSnapshot(): { ui: State; readOnly: boolean; notice?: string; noticeId?: number; refusedEdit?: Extract<Action, { title: string }> };
  dispatch(action: Action): boolean;
  clearNotice(id?: number): void;
  note(message: string): void;
  deleteTasks(uids: readonly string[], reason: 'user' | 'clear'): boolean;
}
export interface MoveOutcome { uid: string }
export interface AccountSource {  // Workspace (via Task 11's adapter object) and, until then, an adapter over AccountStore
  subscribe(listener: () => void): () => void;
  lists(): readonly TaskListInfo[];
  tasks(): readonly ListTask[];
  listSource(listUrl: string): ListSource;
  task(listUrl: string, uid: string): Task | undefined;
  moveTask(fromListUrl: string, uid: string, toListUrl: string): Promise<MoveOutcome>;
}
```
- Every task-list screen, hook and the details session take `ListSource`/`AccountSource` instead of `TaskListController`/`AccountStore`. Remove every read of `reserved`, `movingTo`, `kept`, `refused`, `error`, `storage`, `pending`, `waiting`, `loading`, `loadedOnce` and calls to `refresh`, `retry`, `revert`, `dismissError`, `discardKept`, `watchInput`, `serverEntry`, `flush`, `isHeld`; `withoutMoving` and `STILL_MOVING` go. Clear Completed deletes completed tasks with `deleteTasks(…, 'clear')` (the server recheck moves to the engine later). The held mark stays wired only where Task 11 will provide it (pass `held={false}` for now).
- Root passes `accountSourceFor(runtime.store)` (a small adapter written in `Root.tsx`, deleted in Task 11) so the signed-in and demo paths keep working.

- [ ] **Step 1: Adapt the tests first:** existing task-screen tests build their screen with `makeWorkspace` + `workspace.listSession(id)` instead of the demo runtime where they only exercise local behaviour; keep every testID. Add `sources.test.ts`: `ListSession satisfies ListSource` (a typed assignment that must compile, plus one dispatch through the interface).
- [ ] **Step 2: Run** `npx jest src/features/tasks` → FAIL (screens still typed on the controller).
- [ ] **Step 3: Implement** the narrowing and the removals.
- [ ] **Step 4: Run** `npx jest`, `npx tsc --noEmit`, `npx expo lint` → green.
- [ ] **Step 5: Commit** `Narrow the task-list screens to a list source and drop their sync banners`.

### Task 10: Home and smart results on `AccountSource`

**Files:**
- Modify: `src/features/home/*` (`useHome.ts`, `home.ts`, `operations.ts`, `HomeScreen.tsx`, `Editor.tsx`, `HomeRows.tsx`, `tagEdit.ts`), `src/features/smart/*` (task parts: `SmartScreen.tsx`, `Results.tsx`, `useSmartRows.tsx`, `useSmartNotices.ts`, `sections.ts`, `clearCompleted.ts`, `SmartEditor.tsx`), `src/features/sources.ts`, `src/Root.tsx`
- Delete: `src/features/home/KeptSheet.tsx` and its tests; Home's sync banners and error rows (`storageError`, `error`, `dueItemsError`, `movesError`, `listErrors`, `keptLists`, move notices), `operations.ts`'s `failure`/`retry` paths, `useHome`'s `busy`/`blocked`/`pendingUrl`/`loaded`, `homeWrite`; their tests (`movesBanner.test.tsx` and similar)
- Test: remaining `src/features/home/__tests__`, `src/features/smart/__tests__` (adapted)

**Interfaces:**
- Extends `AccountSource` with:
```ts
  createList(input: { name: string; color: string; icon?: string }): string;
  updateList(listUrl: string, patch: Partial<{ displayName: string; color: string; icon: string; order: number }>): void;
  reorderLists(listUrls: readonly string[]): void;
  deleteList(listUrl: string): Promise<void>;
  editTag(from: string, to: string | null): Promise<{ changed: number }>;
  dispatch(listUrl: string, action: Action): boolean;
```
- `HomeServices` becomes `{ account: AccountSource; meta: LocalMeta; sync?: { run(): Promise<void> } }` plus its current Deck members (`deck`, `boards`) unchanged until Task 11 replaces them with `BoardsSource`; pull to refresh calls `sync?.run()` and otherwise does nothing.
- Groups store list ids (`listUrls` keeps its name until Task 12). `collections.current`/`forgotten` remapping goes: ids never change.
- Smart results keep reading Deck due items from the old `dueItems` until Task 11 (typed `DeckDue` with `cardId: string | number`).

- [ ] **Step 1: Adapt the tests first** onto `makeWorkspace` for local behaviour (creating, renaming, recolouring, reordering and deleting lists; groups; tag rename and delete everywhere for reminders; Today, Scheduled, All, Completed, custom filters, search, Clear Completed); keep testIDs.
- [ ] **Step 2: Run** `npx jest src/features/home src/features/smart` → FAIL.
- [ ] **Step 3: Implement**; the Root adapter grows the new members over `AccountStore`/`CollectionController`.
- [ ] **Step 4: Run** `npx jest`, `npx tsc --noEmit`, `npx expo lint` → green.
- [ ] **Step 5: Commit** `Run Home and smart results on the account source`.

### Task 11: Boards on the workspace, and Root launches into Home

**Files:**
- Modify: `src/features/deck/**`, `src/features/smart/{card.ts,TaggedCards.tsx,logic.ts,sections.ts,Results.tsx,SmartScreen.tsx}`, `src/features/home/{useHome.ts,HomeScreen.tsx,tagEdit.ts}`, `src/Root.tsx`, `src/platform/localMeta.ts`, `src/platform/syncStore.ts`
- Create: `src/ui/WorkspaceContext.tsx`, `src/ui/useQuery.ts`, `src/platform/legacyData.ts`, `src/features/sources.ts` additions
- Delete: `src/features/deck/useDeckNotices.tsx`'s refused banners and every Deck read of `loading`, `loadedOnce`, `pending`, `refused`, `held`, `error`, `storage`, `refresh`, `flush`, `retryOp`, `discardOp`, `listComments`, `resolveId`, `clearError`; `src/features/conflicts` stays but is not mounted; `LoginScreen`, `ExpiredSession` and `DemoMenu` stay in the tree but are not reachable (phase 5 brings them back); Deck UI tests that only cover sync
- Test: `src/features/deck/__tests__` (adapted), `src/ui/__tests__/useQuery.test.tsx`, `src/__tests__/root.test.tsx` (new or adapted)

**Interfaces:**
- Produces:
```ts
// src/ui/useQuery.ts
export function useQuery<T>(select: (state: StoreState) => T): T;   // useSyncExternalStore over the context's store
// src/ui/WorkspaceContext.tsx
export const WorkspaceContext: React.Context<Workspace | null>;
export function useWorkspace(): Workspace;                         // throws outside a provider
// src/features/sources.ts
export interface BoardsSource { boards(): readonly Board[]; session(boardId: string): BoardSession; create(input: { title: string; color: string }): string }
// src/platform/legacyData.ts
export async function removeLegacyData(): Promise<void>;           // deleteDatabaseAsync('forgor-sync.db') if present; clear forgor-local-meta.db once (marker key 'legacy-cleared' in the new namespace)
```
- Deck screens, the card details sheet, comments, labels, Board Settings, tag results and due-card actions take `BoardSession` and string ids. `DeckBoard/DeckStack/DeckCard/DeckLabel/DeckComment` imports leave `src/features`; columns replace stacks in names (`moveCardToColumnEnd`, `columnId`). `useBoardPrefs` saves `currentStackId` as the column id directly (no temporary-id resolution).
- Smart results' Deck items come from `selectDueCards`; `actOnCard` uses `workspace.boardSession(boardId)`.
- **Root:** at launch `removeLegacyData()`, then `new Workspace({ records: openSyncStore('device') /* file forgor.db */, meta: createDeviceMeta() })`, `await workspace.start()`, render the navigation stack inside `WorkspaceContext.Provider`. Home, lists, smart results and boards all use the workspace. No `LoginScreen` at launch, no `AccountRuntime`, no demo; the "Sign Out" and Demo menu entries go from Home for now. `createDeviceMeta()` is `LocalMeta` over the `device` namespace. Change `SqliteSyncStore`'s file name to `forgor.db`.
- Delete Task 9/10's Root adapters over `AccountStore`: the `AccountSource` and `BoardsSource` given to screens are built from the workspace in `src/features/sources.ts` (`accountSourceOf(workspace)`, `boardsSourceOf(workspace)`).

- [ ] **Step 1: Write and adapt the tests first:** `useQuery re-renders only when the selected value changes`; Root test `launches into Home with no account and shows a list created before a relaunch` (render Root with a `MemorySyncStore` injected through a test seam, create a list, unmount, render again over the same records → the list row's testID is present; `LoginScreen`'s testIDs are absent); Deck tests on `makeWorkspace` boards: create, edit, move, done, archive, delete cards; columns and Board Settings; tags; comments and the comment draft; description edit; card details from Today.
- [ ] **Step 2: Run** `npx jest` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx jest`, `npx tsc --noEmit`, `npx expo lint` → green.
- [ ] **Step 5: Phone check prep:** write the steps for the owner in the task report (start Expo Go from the worktree per `docs/development.md`, launch, create a list with subtasks, a board with columns, cards, tags and a comment, force-quit, relaunch, everything is there; no sign-in screen, no banners).
- [ ] **Step 6: Commit** `Launch into Home on the device store, boards included`.

### Task 12: Remove the replaced account layer and rename the transitional names

**Files:**
- Delete (data, with their tests): `accountStore.ts`, `accountRuntime.ts`, `accountLists.ts`, `accountView.ts`, `accountPending.ts`, `accountCache.ts`, `syncedAccount.ts`, `collections*.ts`, `taskList*.ts`, `keptTitles.ts`, `taskRecords.ts`, `taskSeeds.ts`, `transfers.ts`, `transferQueue.ts`, `transferRecords.ts`, `movingLocks.ts`, `dueItems.ts`, `deck/boardController.ts`, `deck/boardCore.ts`, `deck/boardSync.ts`, `deck/boardTypes.ts`, `deck/boardList*.ts`, `deck/boardCreates.ts`, `deck/boardMoves.ts`, `deck/boardRecords.ts`, `deck/opQueue.ts`, `deck/ops.ts`, `deck/executor*.ts`, `deck/transforms.ts`, `deck/holds.ts`, `deck/tagEdits.ts`, `deck/tagLog.ts`, `deck/liveBoards.ts`, `deck/descriptionDrafts.ts`, `deck/comments.ts`, `demo/runtime.ts`, `demo/index.ts` exports of it; `scripts/lists-integration.ts` and `scripts/integration.ts` and their `package.json` entries (`nc:lists-integration`, `nc:integration`), noting in `docs/live-scripts.md` that they return with the engine (part 3).
- Keep (reused by later parts): `caldav/`, `deck/client.ts`, `deck/transport.ts`, `deck/raw.ts`, `deck/types.ts`, `deck/merge.ts`, `deck/conflicts.ts` if it compiles alone (else delete and note it), `deck/labels.ts`, `deck/memoryServer.ts`, `deck/memoryStore.ts`, `deck/order.ts`, `deck/dates.ts`, `demo/store.ts`, `demo/faults.ts` (cut down to what compiles without the runtime), `demo/sampleTasks.ts`, `sync/*`, `session.ts`, `errorText.ts`, `errors.ts`, `loginFlow.ts`, `account.ts`, `local/`, `structure.ts`, `taskConflicts.ts` only if it compiles without the deleted controllers (else delete), `src/model/merge.ts`, `textMerge.ts`. Before deleting, record the last commit that has the old layer in this plan's header (`Old layer last present at: <sha>`), so parts 3–4 can port its edge cases from it.
- Rename: `ListTask.listUrl` → `listId`, `taskKey(listId, uid)`, `TaskItem.listUrl` → `listId`, `ListSource.listUrl` → `listId`, `ListSession.listUrl` → `listId`, `AccountSource` methods' `listUrl` parameters → `listId`, `lists()` returns `TaskList[]` (drop `selectListInfos` and `TaskListInfo` from `src/features`), groups' `listUrls` → `listIds` in `LocalMeta`, `DeckDue.cardId: string`, `BoardPrefs.currentStackId` → `currentColumnId: string`, board prefs ids `string`.
- Test: whole suite.

- [ ] **Step 1: Record** the current commit sha in this plan's header and commit that edit.
- [ ] **Step 2: Delete** the files above; run `npx tsc --noEmit` and fix every remaining reference (only kept modules and UI may reference each other).
- [ ] **Step 3: Rename** the transitional names; `npx tsc --noEmit` → no errors.
- [ ] **Step 4: Run** `npx jest`, `npx tsc --noEmit`, `npx expo lint` → green; `grep -rn "listUrl\|TaskListController\|AccountStore\|DeckBoardController" src scripts` → no hits outside `caldav/` and `deck/client.ts`.
- [ ] **Step 5: Update** `docs/architecture.md`'s code map and data-flow sections and `AGENTS.md`'s layout line so they describe the store, sessions and workspace (the full docs pass is part 6); add a line to `docs/features.md` limits: "Nextcloud sync is being rebuilt; this build keeps everything on the device."
- [ ] **Step 6: Commit** `Remove the account runtime and controllers the store replaced`.
