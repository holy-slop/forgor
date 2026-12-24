# Offline Sync, Conflict Resolution and Cleanup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Forgor works fully offline. It persists pending work and cached data, syncs automatically, merges concurrent cloud changes per the conflict catalogue, and opens a conflict editor for the rest. The backlog and TODOs are finished along the way.

**Architecture:** Hybrid sync. Object fields merge state-based (stored base + local copy, three-way per field, text via diff3). Structural actions (Deck ops, list create and delete, moves) are an ordered persisted log replayed on fresh server state. A SQLite-backed `SyncStore` persists everything. A `SyncScheduler` drives sync on connectivity, foreground and edits. A `ConflictCenter` holds unresolved conflicts for the `ConflictSheet`.

**Tech Stack:** Expo SDK 58 (Expo Go, iOS 26+), TypeScript, `@expo/ui` SwiftUI, Jest (jest-expo), `expo-sqlite`, `expo-network`, `expo-clipboard`, `node-diff3`, ical.js, tsdav.

**Spec:** `docs/superpowers/specs/2026-12-24-offline-sync-design.md`. Read it, including the "Decisions on the review questions" and the catalogue appendix (#1–#50). Task tests cite catalogue numbers.

## Global Constraints

- Read `AGENTS.md` first. `src/model` and `src/data` have **no** React, React Native, `@expo/ui` or `expo-*` imports. Platform code goes in `src/platform`, injected.
- TDD for `src/model` and `src/data`: write the failing test first.
- Install packages only with `npx expo install <pkg>`. Check Expo APIs against `https://docs.expo.dev/versions/v58.0.0/`.
- Navigation stays the `@expo/ui` `NavigationStack` in `src/Root.tsx`. No Expo Router, no `src/app/`. The conflict editor is a sheet.
- Before UI work read `docs/ui-preferences.md` and `docs/expo-ui.md`. Use borderless or plain buttons in multi-button List rows; Copy never discards. UI copy says "Tags", never "Labels".
- Never write to the real Nextcloud server. Never start EAS simulators. App testing is demo and Jest only.
- No flag and no priority. Unknown VTODO properties, RRULE exceptions and Deck fields Forgor doesn't edit survive every write. Unchanged fields are never written.
- Never parse `YYYY-MM-DD` with `new Date(...)`; use `src/model/due.ts` helpers.
- Every task ends with `npx jest`, `npx tsc --noEmit` and `npx expo lint` passing (baseline: 107 suites, 1675 tests green). Commit on branch `offline-sync`, with message lines ending `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Do not edit `README.md`.
- Secrets: no server URLs or credentials in code, tests, logs or commits.

## Review Focus

1. **Crash between a successful PUT and persisting the new base.** On restart the task re-sends. The 412 that follows must match the persisted `uncertain` candidate and continue, with no conflict raised. Test in Task C2.
2. **A local edit to a held (conflicted) item.** The editor's "mine" shows the newest local value, Keep Mine sends it, and the conflict stays until resolved. Tests in Tasks C2 and D3.
3. **Unknown VTODO properties and other clients' exceptions survive an auto-merged write.** `PRIORITY:3` and `X-FOO` added in the cloud are kept after a merge. Test in Task C2.
4. **A Deck card created offline, then edited, moved and tagged before the first sync.** Its temporary id resolves through the whole queue after a restart. A lost POST response adopts the created card instead of duplicating it. Tests in Tasks D2 and D3.
5. **The offline-to-online transition with many lists and boards.** One scheduler pass runs in spec order. Concurrent triggers don't start a second pass (they queue exactly one follow-up), and offline failures raise no error banner. Test in Task E1.

---

## Phase A: Cleanup (backlog)

### Task A1: Shared test fixtures and request gates (G10)

**Files:**
- Create: `src/data/__tests__/helpers/caldav.ts`, `src/data/deck/__tests__/helpers/gates.ts`
- Modify: `src/data/memoryStore.ts`, `src/data/deck/memoryServer.ts`, `src/data/deck/memoryStore.ts` (if present), and the harnesses listed under G10 in `docs/backlog.md`
- Test: the existing suites

**Interfaces:**
- Produces: `todoIcs(fields: Record<string,string>): string`, `listEntry(...)` fixtures, and a `RequestGate` helper (`gate.hold(match)`, `gate.release()`, `gate.fail(match, error)`) used by later data tests. Memory stores keep only product behaviour (ETags, 412, Deck's wiping of omitted fields). Test-only fault hooks move into the helpers through a small `instrument(store)` seam (an optional `beforeRequest` hook on the store's options).

- [ ] Step 1: Inventory the fault-injection and fixture code duplicated across the G10 files. Move it into the two helper files, and replace inline copies in the tests.
- [ ] Step 2: Run `npx jest`. Expected: all 1675 tests pass, with no test deleted (`--listTests` count unchanged).
- [ ] Step 3: Commit "Share CalDAV fixtures and request gates (G10)".

### Task A2: Split queries and isolate persistence (G9)

**Files:**
- Create: `src/model/queryDates.ts` (date helpers: `taskDueInfo`, `deckDueInfo`, `fixedOffsetTimeZone`, `ianaTimeZone`, `deviceTimeZone`), `src/model/search.ts` (`foldText`, `searchTasks`, `tagIndex`)
- Modify: `src/model/queries.ts` (composition only: today, scheduled, all, completed, `evaluateSmartList`, `homeCounts`), `src/model/index.ts` (re-exports unchanged), `src/data/local/index.ts` (split `KeyValueStore` and `MemoryKeyValueStore` into `src/data/local/store.ts`; `LocalMeta` stays)
- Test: `src/model/__tests__/queries.test.ts` (split into `queryDates.test.ts`, `search.test.ts`, `queries.test.ts`), `src/features/smart/__tests__/logic.test.ts`

- [ ] Step 1: Move the tests first into the three files, importing from the new modules. Run them: expect failures (missing modules).
- [ ] Step 2: Move the code. Every public name is still exported from `src/model/index.ts`.
- [ ] Step 3: Run `npx jest src/model src/features/smart src/data`. Expected: PASS. Then run the full checks.
- [ ] Step 4: Update the CONTRACT.md section headings (`queries.ts` → three modules). Commit "Split queries into dates, search and composition (G9)".

### Task A3: Shared local date formatting (G7)

**Files:**
- Create: `src/ui/dateFormat.ts`, with `formatDay(day: string, now: Date, opts?)`, `formatTime(instant: string)`, `formatDue(due: string, now: Date)` and `relativeDayName(day, today)` (pure; `Intl` with the device locale)
- Modify: `src/features/tasks/TaskRowDetails.tsx`, `src/features/tasks/details/dueLogic.ts`, `src/features/deck/board.ts`, `src/features/smart/logic.ts` (use the shared functions; wording stays in the screens)
- Test: `src/ui/__tests__/dateFormat.test.ts`, plus the existing `features/deck/__tests__/board.test.ts` and smart and tasks tests

- [ ] Step 1: Write `dateFormat.test.ts` covering each function in two zones (`process.env.TZ` via `src/model/__tests__/timeZone.cjs` pattern), with all-day dates around midnight.
- [ ] Step 2: Implement it by extracting the duplicated formatting.
- [ ] Step 3: Run the full checks. Commit "Share local date formatting (G7)".

### Task A4: Extract description editor styles and observers (G8)

**Files:**
- Create: `src/features/deck/editor/styles.ts` (CSS strings and style objects), `src/features/deck/editor/layoutObservers.ts` (resize and height observers)
- Modify: `src/features/deck/editor/DescriptionEditorDom.tsx`, `index.ts`, `src/features/deck/CardDescriptionField.tsx`
- Test: `src/features/deck/editor/__tests__/*` (keep `render.test.ts` untouched and green)

- [ ] Step 1: Extract without behaviour change. `DescriptionEditorDom.tsx` keeps the `'use dom'` directive and only imports from these modules; DOM components must stay self-contained, so check the import works in Expo DOM (only plain TS modules, no RN imports).
- [ ] Step 2: Run the full checks. Commit "Extract description editor styles and observers (G8)".

### Task A5: Field retirement timers, board preferences and column layout (G6), plus draft scrolling check

**Files:**
- Create: `src/ui/fieldRetirement.ts` (`createRetirement({ fallbackMs: 800 })` → `{ retire(id), focused(id), pending(): string[], dispose() }`), `src/features/deck/useBoardPrefs.ts`, `src/features/deck/useColumnPages.ts`
- Modify: `src/features/tasks/useKeyboardHandoff.ts`, `src/features/deck/CardEntry.tsx`, `src/features/deck/DeckBoardScreen.tsx`, `docs/expo-ui.md`, `docs/backlog.md`
- Test: `src/ui/__tests__/fieldRetirement.test.ts`, plus the existing keyboard and board tests

- [ ] Step 1: Write `fieldRetirement.test.ts`: retire then focus clears it; retire without focus clears after 800 ms (fake timers); dispose cancels.
- [ ] Step 2: Implement, then use it from both hooks. Move board view and selected-column persistence into `useBoardPrefs` and page selection into `useColumnPages`.
- [ ] Step 3: Check `node_modules/@expo/ui` (58.2.x) types for a List scroll-position or `scrollTo` API. If one exists, scroll an off-screen draft into view in the task list and smart lists. If not, add a line under "Missing" in `docs/expo-ui.md` and delete the backlog line.
- [ ] Step 4: Run the full checks. Commit "Share field retirement; extract board prefs and column pages (G6)".

### Task A6: Split task list screens and share row bindings (G1, part 1)

**Files:**
- Modify and split: `src/features/tasks/{TaskListScreen,ListPanel,TaskListToolbar,TaskRow}.tsx`, `src/features/tasks/useRowActions.ts`, `src/ui/components/NoticeAlert.tsx`
- Create: `src/ui/components/useNoticeQueue.ts` (shared notice selection: picks the oldest notice among controller, store and screen sources, and acknowledges by id), `src/ui/components/confirm.ts` (shared destructive confirmation helper), and focused subcomponents under `src/features/tasks/list/`
- Test: existing `features/tasks/__tests__/*` (including `screenLocks.test.tsx`); new `src/ui/components/__tests__/useNoticeQueue.test.tsx`

- [ ] Step 1: Write `useNoticeQueue.test.tsx`: the oldest of two sources shows first; acknowledging by a stale id clears nothing.
- [ ] Step 2: Split the screens so no file in `features/tasks` exceeds about 300 lines, and replace each screen's notice and confirmation code with the shared helpers.
- [ ] Step 3: Run the full checks. Commit "Split task list screens; share notices and confirmations (G1)".

### Task A7: Split smart and Home screens (G1, part 2) and replace Clipboard

**Files:**
- Modify and split: `src/features/smart/{SmartScreen,SmartEditor,Results,useSmartRows}.tsx`, `src/features/home/{HomeScreen,Editor}.tsx`, `src/features/home/{useHome,operations}.ts`
- Create: `src/platform/clipboard.ts` with `copyText(text: string): Promise<void>` (wraps `expo-clipboard` `setStringAsync`)
- Modify: `src/features/deck/CardDetailsSheet.tsx`, `src/features/home/KeptSheet.tsx`, `src/features/tasks/TaskListScreen.tsx` (use `copyText`), and their tests (mock `../../platform/clipboard`)
- Test: `features/smart/__tests__/{screens,rows}.test.tsx`, `features/home/__tests__/*`

- [ ] Step 1: `npx expo install expo-clipboard`. Update the three Clipboard tests to expect `copyText` calls. Run them: FAIL.
- [ ] Step 2: Implement `copyText` and switch the three screens. Tests PASS.
- [ ] Step 3: Split the smart and Home screens using the A6 helpers (row bindings shared with `useRowActions` where both build the same row actions).
- [ ] Step 4: `grep -rn "Clipboard" src | grep -v platform/clipboard` must find only test mocks. Run the full checks. Commit "Split smart and Home screens; expo-clipboard (G1)".

## Phase B: Sync foundations

### Task B1: Three-way text merge

**Files:**
- Create: `src/model/textMerge.ts`
- Test: `src/model/__tests__/textMerge.test.ts`
- Modify: `package.json` (`npx expo install node-diff3`; add `node-diff3` to Jest `transformIgnorePatterns` if needed)

**Interfaces:**
- Produces:
  ```ts
  export type TextUnit = 'words' | 'lines';
  export type TextHunk = { kind: 'ok'; text: string } | { kind: 'conflict'; base: string; mine: string; cloud: string };
  export interface TextMergeResult { merged: string | undefined; hunks: TextHunk[] } // merged undefined when any conflict
  export function mergeText(base: string, mine: string, cloud: string, unit: TextUnit): TextMergeResult;
  export function joinHunks(hunks: TextHunk[], choices: ('mine' | 'cloud' | 'both')[]): string; // choices indexed by conflict hunk order; 'both' = mine then cloud (lines: separated by newline; words: by a space)
  export function tokenize(text: string, unit: TextUnit): string[]; // words: split keeping whitespace runs as tokens; lines: split keeping '\n' / '\r\n' at line ends
  ```

- [ ] Step 1: Write the tests:
  - `mergeText('buy milk', 'buy oat milk', 'buy milk today', 'words').merged === 'buy oat milk today'`
  - `mergeText('a b c', 'a X c', 'a Y c', 'words')` → `merged` is undefined and `hunks` is `[ok 'a ', conflict {base:'b', mine:'X', cloud:'Y'}, ok ' c']`
  - lines: base `'1\n2\n3\n'`, mine changes line 1, cloud changes line 3 → both kept; CRLF input keeps CRLF
  - identical changes on both sides → merged, with no conflict (`excludeFalseConflicts`)
  - `joinHunks` with `'both'` on words gives `'a X Y c'`
  - `tokenize(x, u).join('') === x` for words and lines (round trip, including leading and trailing whitespace and an empty string)
- [ ] Step 2: Run them: FAIL. Step 3: Implement with `node-diff3`'s `diff3Merge(mine, base, cloud, { excludeFalseConflicts: true })` on token arrays (argument order a=mine, o=base, b=cloud). If the library cannot load under Jest or Metro, implement diff3 on a Myers LCS in the same file instead. Step 4: PASS. Run the full checks.
- [ ] Step 5: Document in CONTRACT.md. Commit "Add three-way text merge".

### Task B2: Task field merge (`mergeTask`)

**Files:**
- Create: `src/model/merge.ts`
- Modify: `src/data/taskListController.ts` (import `sameFields` from the model instead of the local copy), `src/model/index.ts`
- Test: `src/model/__tests__/merge.test.ts`

**Interfaces:**
- Consumes: `mergeText`, `TextHunk` (B1); `tagKey` (`src/model/tags.ts`).
- Produces:
  ```ts
  export type TaskField = 'title' | 'notes' | 'schedule' | 'url' | 'parentUid';
  export interface FieldConflict { field: string; label: string; type: 'scalar' | 'text'; base: unknown; mine: unknown; cloud: unknown; hunks?: TextHunk[] }
  export interface MergeResult<T> { value: T; conflicts: FieldConflict[] } // value: auto-merged fields applied; conflicted fields hold mine
  export function mergeTask(base: Task, mine: Task, cloud: Task): MergeResult<Task>;
  export function applyTaskChoices(merged: Task, conflicts: FieldConflict[], choices: Record<string, 'mine' | 'cloud' | { text: string }>): Task;
  export function sameFields(a: Task, b: Task): boolean;   // moved verbatim from taskListController
  export function scalar3<T>(base: T, mine: T, cloud: T, equal?: (a: T, b: T) => boolean): { value: T; conflict: boolean };
  export function mergeTagSets(base: string[], mine: string[], cloud: string[], key?: (t: string) => string): string[];
  ```
  Labels: `title` "Title", `notes` "Notes", `schedule` "Date and Repeat" (value is `{ due, start, recurrence }`), `url` "URL", `parentUid` "Parent".

- [ ] Step 1: Write the tests, one per catalogue row #1–#13 for tasks:
  - #1: mine changes title, cloud changes notes → both, no conflicts
  - #2: both set due `2026-03-01T09:00:00Z`, one spelled `2026-03-01T10:00:00+01:00`-equivalent via the model's due form → no conflict (compare epoch)
  - #3 and #4: per the B1 examples; an overlap gives a `type: 'text'` conflict with hunks
  - #5: mine due D1, cloud due D2 → one `schedule` scalar conflict whose `mine` and `cloud` are the units
  - #6: base open; mine completed; cloud unchanged → completed. Both completed → `completedAt` is the cloud's
  - #7: recurring, both advanced to the same next due → no conflict
  - #9: base `[a,b]`, mine `[a,b,c]`, cloud `[b,D]` → `[b,D,c]` (removal of `a` kept, case-insensitive key)
  - #10 and #11: scalar conflicts for `url` and `parentUid`
  - #12: both change `sortOrder` → mine; only cloud changes → cloud
  - #13: `createdAt` and `modifiedAt` come from the cloud
  - `applyTaskChoices`: choosing `cloud` for `schedule` sets due, start and recurrence from the cloud; `{ text }` sets the title
- [ ] Step 2: FAIL. Step 3: Implement. Step 4: PASS, then the full checks (the controller still passes using the moved `sameFields`).
- [ ] Step 5: CONTRACT.md `merge.ts` section. Commit "Add task field merge".

### Task B3: Deck merges

**Files:**
- Create: `src/data/deck/merge.ts`
- Test: `src/data/deck/__tests__/merge.test.ts`

**Interfaces:**
- Consumes: `mergeText`, `scalar3`, `FieldConflict`, `MergeResult` (B1, B2); `deckDueInfo` for due equality.
- Produces:
  ```ts
  export type CardFields = { title: string; description: string; duedate: string | null; done: string | null; labels: number[] };
  export function cardFields(card: DeckCard): CardFields;
  export function mergeCard(base: CardFields, mine: Partial<CardFields>, cloud: CardFields): MergeResult<CardFields>; // fields absent from mine = unchanged
  export function mergeNamed<T extends { title: string; color?: string }>(base: T, mine: Partial<T>, cloud: T): MergeResult<T>; // board, stack, label: title and colour scalar
  export function mergeComment(base: string, mine: string, cloud: string): MergeResult<string>; // words
  ```

- [ ] Step 1: Tests for #32 (text), #33 (due scalar, with date-only `2026-03-01` equal to a local-23:59 instant through `deckDueInfo`), #34 (done truthiness: mine done, cloud unchanged → mine; both done → the cloud's timestamp), #35 (label id set merge), `mergeNamed` (#43, #46, #47 scalar) and #49.
- [ ] Step 2: FAIL → implement → PASS. Run the full checks. Commit "Add Deck merges".

### Task B4: SyncStore

**Files:**
- Create: `src/data/sync/store.ts`, `src/platform/syncStore.ts`
- Test: `src/data/sync/__tests__/store.test.ts`, `src/platform/__tests__/syncStore.test.ts` (mock `expo-sqlite` as `localMeta.test.ts` does for kv-store)

**Interfaces:**
- Produces:
  ```ts
  export interface SyncStore {
    get<T>(key: string): Promise<T | undefined>;
    scan<T>(prefix: string): Promise<{ key: string; value: T }[]>;   // ordered by key
    batch(puts: { key: string; value: unknown }[], deletes?: string[]): Promise<void>; // atomic
    clear(): Promise<void>;  // this namespace only
  }
  export class MemorySyncStore implements SyncStore {}
  export class CorruptRecordError extends Error { key: string }
  // platform:
  export function openSyncStore(namespace: string): SyncStore; // SqliteSyncStore over openDatabaseAsync('forgor-sync.db'), table records(key TEXT PRIMARY KEY, value TEXT), keys `${namespace}/${key}`, values JSON {v:1,value}; batch in withTransactionAsync
  ```

- [ ] Step 1: Contract tests run against both implementations (the platform one with a fake `SQLiteDatabase` that records SQL and keeps rows in a Map): put/get round trip; scan returns only the prefix, ordered by key; a batch that throws midway leaves no puts; `clear` keeps other namespaces; a `{v:2}` value reads as undefined; malformed JSON throws `CorruptRecordError`.
- [ ] Step 2: FAIL → implement (`npx expo install expo-sqlite` is already a dependency; use the main async API) → PASS. Run the full checks. Commit "Add SyncStore".

### Task B5: Connectivity

**Files:**
- Create: `src/data/sync/connectivity.ts`, `src/platform/connectivity.ts`
- Test: `src/data/sync/__tests__/connectivity.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface Connectivity { readonly online: boolean | undefined; subscribe(listener: (online: boolean | undefined) => void): () => void }
  export class ManualConnectivity implements Connectivity { set(online: boolean | undefined): void }
  // platform:
  export function networkConnectivity(): Connectivity; // expo-network: online = isConnected === false || isInternetReachable === false ? false : (isConnected === undefined ? undefined : true); initial value from getNetworkStateAsync, updates from addNetworkStateListener
  ```

- [ ] Step 1: `npx expo install expo-network`. Test `ManualConnectivity` (notifies only on change; unsubscribe works) and the mapping function `toOnline(state)` exported from the platform file (pure, tested with plain objects).
- [ ] Step 2: FAIL → implement → PASS. Run the full checks. Commit "Add connectivity".

### Task B6: ConflictCenter

**Files:**
- Create: `src/data/sync/conflicts.ts`
- Test: `src/data/sync/__tests__/conflicts.test.ts`

**Interfaces:**
- Consumes: `SyncStore` (B4), `FieldConflict` (B2).
- Produces: the `Conflict`, `ConflictOwner`, `ConflictOption` (`{ id: string; label: string }`) and `Resolution` types from the spec, plus:
  ```ts
  export type ConflictResolver = (conflict: Conflict, resolution: Resolution) => Promise<void>;
  export class ConflictCenter {
    constructor(store: SyncStore, now?: () => Date);
    hydrate(): Promise<void>;
    subscribe(listener: () => void): () => void;
    getSnapshot(): { conflicts: readonly Conflict[] };          // sorted by detectedAt, then id
    register(ownerKey: string, resolver: ConflictResolver): () => void; // ownerKey = ownerKey(owner)
    record(conflict: Omit<Conflict, 'detectedAt'>): Promise<void>; // same id replaces the record and keeps detectedAt
    resolve(id: string, resolution: Resolution): Promise<void>;  // calls the owner's resolver, then removes; resolver throws → kept
    dropOwner(owner: ConflictOwner): Promise<void>;
    has(id: string): boolean;
  }
  export function ownerKey(owner: ConflictOwner): string;
  export function conflictId(owner: ConflictOwner, objectKey: string, kind: Conflict['kind']): string;
  ```

- [ ] Step 1: Tests: record persists, and a new instance reloads it after `hydrate`; re-recording keeps `detectedAt`; resolve routes to the right resolver and removes the record; a resolver that throws leaves it; `dropOwner` removes only that owner's records; listeners fire once per change.
- [ ] Step 2: FAIL → implement → PASS. Run the full checks. Commit "Add ConflictCenter".

## Phase C: Reminders and lists offline

### Task C1: Persist and hydrate task list controllers

**Files:**
- Create: `src/data/taskRecords.ts` (record codec: `TaskRecord`, `toRecord`, `fromRecords`)
- Modify: `src/data/taskListController.ts`, `src/data/accountStore.ts` (passes a `SyncStore` and hydrates controllers before the first refresh)
- Test: `src/data/__tests__/taskListController.persistence.test.ts`

**Interfaces:**
- Consumes: `SyncStore`.
- Produces: `ControllerOptions.records?: SyncStore` and `TaskListController.hydrate(): Promise<void>` (loads `task/<listUrl>/*` and `kept/<listUrl>/*`, sets `loadedOnce: true` when any record exists). Records follow the spec table. Kept titles get `KeptTitle.id` from a persisted counter.
  ```ts
  interface TaskRecord { base?: { url: string; etag: string; ics: string }; local?: Task; deleted?: { reason: 'user' | 'clear' }; dirty: boolean; rev: number; uncertain?: Task[]; acknowledged?: { url: string; task: Task }; filename?: string; held?: 'conflict' }
  ```

- [ ] Step 1: Tests (memory CalDAV store and `MemorySyncStore`):
  - edit a title, dispose, create a new controller on the same stores, hydrate → it is dirty with the edited title and `pending === 1`, and flush writes it
  - a write in flight records `uncertain` in the store before the PUT is answered (gate the store with A1's `RequestGate`)
  - a refresh persists bases. After hydrating offline (the store throws offline) the tasks show, and `loadedOnce` is true
  - kept titles survive a restart
  - records of a clean task store only `base` (no `local`)
- [ ] Step 2: FAIL → implement. Persist through a per-controller write-behind queue that batches the changed uids at most once per microtask turn. The worker awaits the pending batch before sending (spec write ordering). → PASS. Run the full checks.
- [ ] Step 3: Commit "Persist task list controllers".

### Task C2: Merge on conflict instead of taking the server version

**Files:**
- Modify: `src/data/taskListController.ts` (replace `applyConflict`; add hold state, resolver, `deleted.reason`)
- Test: `src/data/__tests__/taskListController.merge.test.ts`; update the existing tests that expect "Showing the latest version" notices

**Interfaces:**
- Consumes: `mergeTask`, `applyTaskChoices` (B2), `ConflictCenter` (B6), `updateTodoIcs` (`src/model/vtodo.ts`).
- Produces: `ControllerOptions.conflicts?: ConflictCenter`; `TaskListController.isHeld(uid): boolean`; and controller actions `deleteTasks(uids, reason: 'user' | 'clear')` (used by Clear and smart delete; the reducer's `delete` keeps `'user'`). Conflict ids come from `conflictId({kind:'list',url}, uid, kind)`, and the record's `object` is `{ type:'task', key: uid, title, where: listName }`.

- [ ] Step 1: Tests:
  - #3 auto: base "buy milk", local "buy oat milk", the cloud edits it to "buy milk today" (a direct store edit) → flush writes "buy oat milk today" with If-Match of the cloud's ETag, no conflict, no notice
  - unknown properties: the cloud adds `PRIORITY:3` and `X-FOO:1`, then an auto-merge write → both still in the ICS (Review Focus 3)
  - overlap → a conflict recorded; the task is held (no PUT, `waiting` counts it); local shows the local title; a later local edit changes the conflict's mine side as read live; resolving `{choices:{title:'cloud'}}` writes the cloud title, and `{text}` writes that text (Review Focus 2)
  - #14: cloud delete + local edit → `editedDeleted` with options `restore` and `accept`. Restore re-creates it (If-None-Match) with local fields; accept removes it locally
  - #15: local delete, cloud title edit → `deletedEdited` (`delete` / `keep`); cloud changed only `X-APPLE-SORT-ORDER` → the delete goes through without a conflict
  - #24: `deleteTasks([uid], 'clear')` and the cloud reopened the task → no delete, a notice, the task is shown open
  - Review Focus 1: simulate PUT success with a lost response and a crash (persisted `uncertain`, controller recreated) → the 412 matches the candidate, no conflict
  - restart with a held conflict → still held after hydrate
- [ ] Step 2: FAIL → implement:
  - on 412 or vacancy, after the existing uncertain-candidate check, GET fresh and branch per the spec
  - a refresh that brings a newer server version for a dirty task stores it as `pendingRemote` but keeps the base (the write meets a 412 as today, and the merge happens there)
  - resolver: register with the center under `ownerKey`
- [ ] Step 3: PASS. Run the full checks. Commit "Merge task conflicts three-way".

### Task C3: Structural checks after refresh

**Files:**
- Modify: `src/data/taskListController.ts` (or a new `src/data/structure.ts` with a pure `structuralConflicts(base: TaskMap, local: TaskMap, cloud: TaskMap, deleted: Map<uid,reason>)`)
- Test: `src/data/__tests__/structure.test.ts`, `taskListController.merge.test.ts`

**Interfaces:**
- Produces: `structuralConflicts(...) → { orphans: string[]; deletedWithNewChildren: { uid: string; children: string[] }[]; cycles: [string, string][] }`. The controller turns these into conflicts: `orphan` with options `restoreParent`, `topLevel` and `discard`; `deletedEdited` with `detail.affected` set to the child titles; and a `fields` conflict on `parentUid` for cycles.

- [ ] Step 1: Tests for #17, #18, #19 (a completed parent plus a new open cloud child → nothing reported) and #20.
- [ ] Step 2: FAIL → implement (run after each successful refresh while anything is dirty or held) → PASS. Resolver tests: `topLevel` clears `parentUid`; `restoreParent` re-creates the parent from its base ICS; `discard` deletes the local create.
- [ ] Step 3: Run the full checks. Commit "Detect structural task conflicts".

### Task C4: CollectionController (lists offline)

**Files:**
- Create: `src/data/collections.ts`
- Modify: `src/data/accountStore.ts` (uses it for `lists`), `src/features/home/operations.ts` and `src/features/home/listDeletion.ts` (call the controller instead of `lists.*`; keep `LocalMeta` icon fallback and group cleanup), `src/features/home/useHome.ts`
- Test: `src/data/__tests__/collections.test.ts`; update `features/home/__tests__/*`

**Interfaces:**
- Consumes: `SyncStore`, `ConflictCenter`, `TaskListsApi` (`src/data/caldav/collections.ts`: `listTaskLists`, `createList`, `updateList`, `deleteList`), `scalar3`.
- Produces:
  ```ts
  export class CollectionController {
    constructor(opts: { api: TaskListsApi; records: SyncStore; conflicts: ConflictCenter; session?: WriteSession; now?: () => Date });
    hydrate(): Promise<void>;
    getSnapshot(): { lists: TaskListInfo[]; pending: number };   // local view: bases + local fields, offline creates included, offline deletes excluded
    create(input: { displayName: string; color: string; icon?: string }): string;  // returns the URL (slug chosen locally)
    update(url: string, patch: Partial<{ displayName: string; color: string; icon: string; order: number }>): void;
    remove(url: string): void;
    applyDiscovery(lists: TaskListInfo[]): void; // remote changes: merges fields, detects #28 #30
    flush(): Promise<void>;                       // creates, patches, deletes in that order
    exists(url: string): boolean;                 // created on the server (list controllers gate on it)
  }
  ```

- [ ] Step 1: Tests: #26 (rename on both sides → conflict; recolour on one side → auto), #27, #28 (cloud deletes a list with a dirty task → `containerGone` with options `recreate` and `discard`, and `detail.texts` holding the dirty titles), #29 (local delete while the cloud ctag changed and a task was added → `containerDeleteChanged`), #30 (`readOnly`), #31; offline create then restart then flush → MKCALENDAR once; a 409 slug taken → a new slug, with the list controller's URL remapped (the `onRemap(oldUrl, newUrl)` callback is tested).
- [ ] Step 2: FAIL → implement → PASS. The account store's existing blocked and refused list paths (`refusedLists`, `blockedLists`, `discardBlocked`) are re-expressed as `readOnly` and `containerGone` conflicts. Delete the old paths and their UI (`KeptSheet` keeps only kept titles).
- [ ] Step 3: Run the full checks. Commit "Lists offline through CollectionController".

### Task C5: Extract moves (G3)

**Files:**
- Create: `src/data/transfers.ts` (`TransferRunner` with `moveTask`, `transfer`, `planMove`, `readAgain`, `moveNotice`, and the record I/O through `SyncStore` key `transfer/<id>`, reading legacy `transfer.v1.*` from `LocalMeta`'s `KeyValueStore` once and migrating it)
- Modify: `src/data/accountStore.ts` (delegates `moveTask`)
- Test: move the move tests from `accountStore.test.ts` and `taskListController.transfer.test.ts` that target orchestration into `src/data/__tests__/transfers.test.ts`, unchanged in substance; add a migration test

- [ ] Step 1: Pure extraction. All existing move tests pass. Add a test that a legacy `transfer.v1.` record resumes and is migrated.
- [ ] Step 2: Run the full checks. Commit "Extract move orchestration (G3)".

### Task C6: Queued offline moves

**Files:**
- Modify: `src/data/transfers.ts`, `src/data/taskListController.ts` (subtree locks: `lockMoving(uids, target)`, `isMoving(uid)`; edits refused with the spec copy), `src/data/accountStore.ts` (`tasks` view: locked subtree shown at the end of the target with `moving: true`, hidden in the source), `src/features/tasks/TaskRow.tsx` (dimmed and "Moving"), Move Results UI (`placement: 'queued'`)
- Test: `src/data/__tests__/transfers.queue.test.ts`

**Interfaces:**
- Produces: `MoveResult['placement']` gains `'queued'`. `TransferRunner.runQueued(): Promise<void>` is called by the scheduler. `ListTask` gains `moving?: boolean`.

- [ ] Step 1: Tests:
  - offline move → resolves `queued` at once and the subtree is locked
  - edit refused with "This reminder is still moving. You can edit it once it has synced."
  - restart keeps the queue
  - online `runQueued` → subtree field edits flushed first, then MOVE, then placement
  - #21: cloud title edit merged
  - #22: cloud moved the root to list C → `moveClash` with options `mine` (move to my target) and `cloud`
  - #22: cloud deleted the root → `editedDeleted`
  - #23
  - moving the queued subtree again retargets the record; moving it back cancels the record
- [ ] Step 2: FAIL → implement → PASS. Run the full checks. Commit "Queue moves offline".

### Task C7: Account cache and offline status

**Files:**
- Modify: `src/data/accountStore.ts` (hydrate list infos and the due cache from `SyncStore` keys `lists` and `due`; the `offline` flag no longer sets `error` text; the snapshot gains `waitingCount`), `src/data/accountRuntime.ts` (builds `SyncStore`, `ConflictCenter` and `CollectionController`; `hydrate()` before the first refresh), `src/Root.tsx` and the platform wiring (`openSyncStore(accountNamespace(account))`), the screens' banners (offline shows the status line "Offline · N changes waiting", or "Offline" with no pending work, through `src/ui/components/States.tsx`)
- Test: `src/data/__tests__/accountRuntime.test.ts`, `accountStore.test.ts` (offline cold start: Home counts from the cache)

- [ ] Step 1: Tests: a cold start with a failing network shows cached lists, tasks and due items with no error banner text; signing out with Discard clears the namespace; a same-account resume keeps the records.
- [ ] Step 2: FAIL → implement → PASS. Run the full checks. Commit "Cache account data for offline start".

## Phase D: Deck offline

### Task D1: Serializable Deck ops, transforms and executor (G2)

**Files:**
- Create: `src/data/deck/ops.ts` (`DeckOp` union exactly as in the spec, plus `opId: string` and `attempts: number` on each), `src/data/deck/transforms.ts` (pure `applyOp(state: BoardState, op: DeckOp): BoardState`, plus the state helpers moved out of `boardController.ts`: `withBoard`, `withCard`, `placeCard`, `moveCardState`, `sortStacks`, `findCard`), `src/data/deck/executor.ts` (`runOp(api: DeckApi, op: DeckOp, ctx: ExecContext): Promise<Commit>`)
- Modify: `src/data/deck/boardController.ts` (public API unchanged; builds ops; the queue holds `DeckOp` data; comment recovery and label commands go through the same queue)
- Test: existing `boardController.test.ts` green; new `transforms.test.ts` (each op kind's optimistic effect) and `executor.test.ts` (each op kind's requests against `memoryServer`)

**Interfaces:**
- Produces: `BoardState` (exported from `transforms.ts`), `ExecContext { resolveId(id: number): number; confirmed(): BoardState; now(): Date }`, `type Commit = (s: BoardState) => BoardState`. `DeckBoardController` keeps every public method listed in `boardController.ts` today.

- [ ] Step 1: Write `transforms.test.ts` and `executor.test.ts` for every op kind. FAIL.
- [ ] Step 2: Refactor; behaviour stays identical (including `advanceQueuedBases` for now). PASS, with the existing controller tests unchanged and green.
- [ ] Step 3: Run the full checks. Commit "Serializable Deck ops (G2)".

### Task D2: Persisted Deck queue, id map, coalescing and board cache

**Files:**
- Modify: `src/data/deck/boardController.ts`, `src/data/accountRuntime.ts` (controllers get `records` and `conflicts`; a `boardController(id)` factory hydrates from the cache)
- Create: `src/data/deck/boardRecords.ts`
- Test: `src/data/deck/__tests__/boardController.persistence.test.ts`

**Interfaces:**
- Produces: `DeckBoardControllerOptions.records?: SyncStore` and `conflicts?: ConflictCenter`; `DeckBoardController.hydrate(): Promise<void>`. Keys are `board/<id>`, `deckop/<boardId>/<seq padded to 10 digits>` and `deckids/<boardId>`. Coalescing follows the spec.

- [ ] Step 1: Tests:
  - offline: create a card, edit it, move it, assign a tag → restart → hydrate shows it → online flush → one POST, then the edit, move and assign with the mapped id (Review Focus 4)
  - two consecutive edits produce one stored op
  - the board shows from the cache offline
  - an op is deleted from the store only after its commit
- [ ] Step 2: FAIL → implement → PASS. Run the full checks. Commit "Persist the Deck queue".

### Task D3: Deck merges, conflicts and failure policy

**Files:**
- Modify: `src/data/deck/executor.ts`, `src/data/deck/boardController.ts` (remove `advanceQueuedBases`, `changedElsewhere` and `changedOnServer` handling; add hold rules, the resolver and `snapshot.refused` with `retryOp(opId)` and `discardOp(opId)`), `src/data/deck/client.ts` (`updateCard` no longer merges with `basedOn`; it takes a full field set), `src/features/deck/DeckBoardScreen.tsx` and `useDeckNotices.tsx` (show refused ops with Retry and Discard, following the task list's refused UI)
- Test: `src/data/deck/__tests__/boardController.merge.test.ts`

**Interfaces:**
- Consumes: `mergeCard`, `mergeNamed`, `mergeComment` (B3), `ConflictCenter`.
- Produces: `DeckBoardSnapshot.refused: { opId: string; message: string }[]`, `DeckBoardSnapshot.held: number[]` (card ids held on conflicts), `retryOp`, `discardOp`. Conflict owner `{kind:'board', id}`.

- [ ] Step 1: Tests:
  - #32 auto and overlap; #33; #34; #35
  - #36 `labelGone` (`recreate` / `drop`)
  - #37 `moveClash`
  - #38
  - #39 archived (`unarchive` / `keepArchived`)
  - #40 both directions (`restore` creates a new card with the fields and labels; `accept`)
  - #41 `containerGone` (`recreate` / `discard`)
  - #42: the cloud set `startdate` and the PUT echoes it
  - #43, #44, #45 (create a tag offline whose title the cloud already has → adopted, no POST), #46, #47
  - hold rules (spec decision 12): a held card edit holds a later move of the same card and a delete of its column, while an edit of another card runs
  - failure policy (decision 10): a 503 keeps the op; 5 failures move it to `refused`; a 500 "This board is archived." goes straight to `refused`; `discardOp` rolls back
  - uncertain create (decision 8): the POST commits, the response is lost, a re-list finds it → adopted, no second POST; nothing found → resent
- [ ] Step 2: FAIL → implement → PASS. Run the full checks. Commit "Merge Deck conflicts; hold refused ops".

### Task D4: Comments and tag rename through the queue

**Files:**
- Modify: `src/data/deck/boardController.ts` (`writeComment` enqueues `addComment`, `editComment` or `deleteComment`; drafts and the last listing persisted in `comments/<cardId>`), `src/data/deck/labels.ts` (`planLabelEdit(board: DeckBoard, cards: DeckCard[], from: string, to: string | null): DeckOp[]` replaces the direct calls), `src/features/home/tagEdit.ts` (applies the plans through `boardController(id)` for every board, skipping boards without `canManage`), `src/features/deck/CardComments.tsx` and `CardDetailsSheet.tsx` (queued comments show as "Waiting to send")
- Test: `src/data/deck/__tests__/labels.test.ts` (rewritten for `planLabelEdit` with the same cases), `boardController.comments.test.ts`

- [ ] Step 1: Tests:
  - add a comment offline → it shows queued → restart → it sends once online
  - #49 merge and overlap conflict
  - #50 (card deleted in the cloud → `containerGone` with `detail.texts`)
  - a transport failure on POST keeps the existing "may already be posted" hold
  - tag rename offline across two boards → ops queued → online → the same server end state as today's `editLabelEverywhere` tests
- [ ] Step 2: FAIL → implement → PASS. Run the full checks. Commit "Queue comments and tag edits".

### Task D5: Board list offline and full-sync board caching

**Files:**
- Create: `src/data/deck/boardList.ts` (`BoardListController`: cached `DeckBoard[]`, queued `createBoard` with a temporary id; boards created offline hold their own queue until mapped; `refresh(full)` fetches stacks for boards whose `lastModified` changed and stores `board/<id>`)
- Modify: `src/features/home/useHome.ts` and `HomeScreen` board creation, `src/data/accountRuntime.ts`, `src/Root.tsx` (board routes accept temporary ids and follow the remap)
- Test: `src/data/deck/__tests__/boardList.test.ts`

- [ ] Step 1: Tests: create a board offline, add a column and a card → online → the board, column and card are created in order with mapped ids, and the route remaps; a full refresh fetches stacks only for changed boards; a tag view works offline on a board never opened (cache from a full sync).
- [ ] Step 2: FAIL → implement → PASS. Run the full checks. Commit "Boards offline".

## Phase E: Scheduling

### Task E1: SyncScheduler and runtime wiring

**Files:**
- Create: `src/data/sync/scheduler.ts`; `src/platform/appState.ts` (`onForeground(cb): () => void`)
- Modify: `src/data/accountRuntime.ts` (owns the scheduler and exposes `syncStatus`), `src/Root.tsx` (connectivity and foreground hooks), pull-to-refresh call sites (`scheduler.run({ full: true })`), and the controllers' edit kicks (notify the scheduler)
- Test: `src/data/sync/__tests__/scheduler.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface SyncParticipants { collections: CollectionController; store: AccountStore; transfers: TransferRunner; boards: BoardListController; boardControllers(): DeckBoardController[]; refreshDue(): Promise<void> }
  export class SyncScheduler {
    constructor(p: SyncParticipants, connectivity: Connectivity, opts?: { now?: () => Date; setTimer?: typeof setTimeout; clearTimer?: typeof clearTimeout });
    run(opts?: { full?: boolean }): Promise<void>;   // one pass at a time; calls during a pass queue exactly one follow-up (full if any caller asked full)
    noteEdit(): void;                                 // debounced 300 ms run
    foreground(): void;                               // full if the last full pass was >= 5 min ago
    getSnapshot(): { offline: boolean; running: boolean; lastFullAt?: string };
    dispose(): void;
  }
  ```
  Backoff 5 s, doubling to 300 s, reset on a pass with no offline failure. Order follows spec steps 1–6.

- [ ] Step 1: Tests (fake timers, `ManualConnectivity`, spies on the participants): the online transition runs one pass in order; 3 triggers during a pass give exactly one follow-up (Review Focus 5); offline failures set `offline: true` and schedule the backoff (5, 10, 20 s…); going online cancels the backoff and runs; `foreground` within 5 min runs a non-full pass; `dispose` stops timers.
- [ ] Step 2: FAIL → implement → wire it up → PASS. Run the full checks. Commit "Add the sync scheduler".

## Phase F: Conflict editor and demo

### Task F1: Conflict editor sheet

**Files:**
- Create: `src/ui/editingActivity.ts` (`useEditingActivity(active: boolean)`, `editingActivity.subscribe` and `getSnapshot(): number`), `src/features/conflicts/ConflictSheet.tsx`, `src/features/conflicts/ConflictSection.tsx`, `src/features/conflicts/TextMergeRows.tsx`, `src/features/conflicts/format.ts` (raw value → display text per field: schedule through `src/ui/dateFormat.ts`, tags joined, empty → "None"), `src/features/conflicts/useConflictPrompt.ts`
- Modify: `src/Root.tsx` (mount the sheet), `EditableTitle`, `CardEntry` and the details, settings and card sheets (register activity), the Home ••• menu ("Resolve Conflicts (N)"), `TaskRow` and the card rows (`exclamationmark.triangle` when `isHeld` or `held`)
- Test: `src/features/conflicts/__tests__/ConflictSheet.test.tsx`, `useConflictPrompt.test.ts`, `format.test.ts`

**Interfaces:**
- Consumes: `ConflictCenter` (from the runtime and the demo runtime), `joinHunks` (B1).

- [ ] Step 1: Tests (testIDs `conflict-section-<id>`, `conflict-choice-<id>-<field>`, `conflict-hunk-<id>-<field>-<n>`, `conflict-text-<id>-<field>`, `conflict-option-<id>`, `conflict-done`, `conflict-later`):
  - a scalar Mine/Cloud choice → Done → `resolve(id, {kind:'fields', choices:{schedule:'cloud'}})`
  - a text hunk choice "Both" updates the merged field; editing the field by hand then changing a hunk keeps the hand edit
  - an option conflict → `{kind:'option', option}`
  - unresolved sections stay after Done
  - Copy calls `copyText`, never resolves
  - prompt: a new conflict while activity is 1 → not shown; activity drops to 0 → shown; a count that didn't grow → not reopened after Later
- [ ] Step 2: FAIL → implement with `DetailsSheetFrame` (Cancel → "Later", Done), inset grouped sections, segmented `Picker`, `TextField` with `axis="vertical"` for merged text (follow `docs/expo-ui.md`) → PASS. Run the full checks. Commit "Add the conflict editor".

### Task F2: Demo faults and Demo menu (backlog item 1)

**Files:**
- Create: `src/data/demo/faults.ts`
- Modify: `src/data/demo/{store,index}.ts`, `src/data/memoryStore.ts` and `src/data/deck/memoryServer.ts` (an optional `network?: { online: boolean }` that makes requests throw `new TypeError('Network request failed')`), the demo runtime wiring in `src/Root.tsx`, and the Home ••• menu (a "Demo" submenu only in demo mode)
- Test: `src/data/demo/__tests__/faults.test.ts`, `src/features/home/__tests__/demoMenu.test.tsx`

**Interfaces:**
- Produces:
  ```ts
  export class DemoFaults {
    constructor(deps: { connectivity: ManualConnectivity; todos: MemoryTodoStore; deck: MemoryDeckServer; store: AccountStore; boards: () => DeckBoardController[] });
    setOnline(online: boolean): void;
    simulateCloudEdits(): Promise<string>;   // returns a summary for an alert, e.g. "Changed 3 reminders and 2 cards in the cloud."
    failNextMove(): void;
    hideList(url?: string): void;            // the first list when omitted; it reappears on the next full refresh
  }
  ```
  `simulateCloudEdits` follows the spec's scripted set against current dirty or held items, falling back to the first items.

- [ ] Step 1: Tests: offline → controller writes stay pending, with no error text; `simulateCloudEdits` then online → at least one `fields`, one `editedDeleted`, one Deck `fields` and one `moveClash` conflict appear (a scripted scenario: edit task 1's title and task 2's notes, delete task 3 locally, edit card 1's description, move card 2 locally); `failNextMove` → Move Results with Retry; `hideList` while editing → List Unavailable.
- [ ] Step 2: FAIL → implement → PASS. Run the full checks. Commit "Demo offline and conflict hooks".

## Phase G: Docs and final checks

### Task G1: Docs, backlog and leftovers

**Files:**
- Modify: `docs/features.md`, `docs/architecture.md`, `docs/behaviour-rules.md`, `docs/nextcloud-api.md` (the recovery policy rewritten: merge rules, Deck race window, uncertain creates), `src/model/CONTRACT.md`, `docs/development.md` (demo menu, phone checklist for offline and conflicts), `docs/backlog.md` (empty, or blocked items with reasons), `AGENTS.md` (index rows if new docs)

- [ ] Step 1: Update the docs per the spec's "Docs to update" list. `grep -rn "Restarting loses\|Do not add a general three-way merge\|Sync needs connectivity" docs` → no matches.
- [ ] Step 2: `grep -rnE "TODO|FIXME" src scripts` → none. Run `scripts/leak-check.sh` (warnings for missing config are fine). Run the full checks.
- [ ] Step 3: Commit "Document offline sync and conflicts". Do **not** delete the spec and plan yet: the owner's rule waits for their phone check.

### Task G2: Whole-branch review and fix wave

- [ ] Step 1: Dispatch a whole-branch code review (superpowers:requesting-code-review) against `main`. Fix confirmed findings with tests.
- [ ] Step 2: Run the full checks. Commit fixes.
