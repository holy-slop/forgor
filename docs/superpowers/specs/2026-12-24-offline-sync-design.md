# Offline sync, conflict resolution and codebase cleanup: design

Date: 2026-12-24. Branch: `offline-sync`.

## Intent

The owner wants Forgor to work fully offline. Every read and edit works without a connection, survives an app restart and syncs when the connection returns. Concurrent changes from the web app or another device merge automatically wherever the outcome is unambiguous. When they cannot, a conflict editor opens. It offers a three-way merge for text and, for every change, Keep Mine / Use Cloud. The same round also finishes every pending refactoring and TODO, so the code is clean at the end.

The data is edited mostly by one person (the owner on the phone, the web app and other devices), not by teams. So auto-merge leans aggressive: ordering, tags and replayed bulk actions never ask. The editor only reports "changed in the cloud", without naming who changed it.

## Goals

1. **Offline reads.** A cold start without a network shows the last known lists, tasks, boards, columns, cards, labels, comments already loaded and due items.
2. **Offline writes.** Every edit the app offers is accepted offline and persisted. This covers tasks, lists, groups (local already), boards, columns, labels, cards, comments, moves, Clear and tag rename everywhere. Pending work survives restarts. Kept titles and unsent comment drafts persist as well.
3. **Automatic sync.** Sync runs when connectivity returns, on foreground, after edits and on pull-to-refresh. While offline it backs off quietly, with no error banners. An "Offline · N changes waiting" status replaces the offline error.
4. **Merging.** Merge per the conflict catalogue (appendix). Auto-merge everything except real either/or choices.
5. **Conflict editor.** It opens on its own when a sync produces a conflict, but never over an active text field or details sheet. It can be reopened from Home. It is functional, not polished, and built from the existing sheet and row components.
6. **Demo.** In demo mode the owner can go offline, fake cloud edits that conflict with local edits, fail the next move and hide a list. Every new flow must be testable in Expo Go without an account.
7. **Clean code.** Implement every backlog item in `docs/backlog.md` (G1–G10 plus the three loose items). Replace deprecated APIs. At the end the backlog is empty and the docs describe the new system.

## Non-goals

- Sync while the app is closed (Expo Go background tasks are not worth the setup; the next foreground syncs).
- Signing in offline (Login Flow v2 needs the server).
- Naming who made a cloud change.
- Visual polish of the conflict editor (follow-up with the owner).
- Assignees, attachments and archived-item browsing (still out of scope).
- Persisting demo data across restarts (leaving the demo still discards it).

## Anti-goals

- **Silent loss.** No path may drop a local edit or a cloud edit without either an auto-merge rule that keeps both intents or an explicit choice in the editor. The current "server version wins with a notice" behaviour goes away.
- **Writing what nobody changed.** The byte-for-byte rule stays: unchanged fields are never written, and unknown VTODO properties, Deck fields Forgor doesn't edit and other clients' RRULE exceptions survive every merge.
- **Breaking purity.** `src/model` and `src/data` stay free of React, React Native, `@expo/ui` and `expo-*`. Platform adapters go in `src/platform` and are injected.
- **Breaking interop** with the Nextcloud Tasks web app (`RELATED-TO;RELTYPE=PARENT`, `X-APPLE-SORT-ORDER`, Deck date conventions).

## Constraints

- Expo SDK 58 in Expo Go, iOS 26+. No custom native code. Modules used are all in Expo Go: `expo-sqlite` (main async API with `withTransactionAsync`), `expo-network` (`addNetworkStateListener`, `getNetworkStateAsync`, fields `isConnected` and `isInternetReachable`, either may be undefined) and `expo-clipboard` (`setStringAsync`). Install with `npx expo install`.
- CalDAV has ETags and 412. Deck has no conditional writes, and `lastModified` has one-second resolution, so detection compares field values against the stored base. The window between the GET and the PUT remains a residual race. Document it; it cannot be closed client-side.
- Deck maps a missing id to **403**. Distinguish "deleted" from "forbidden" by re-reading the board listing, as today's 404 handling does.
- The project rules in `AGENTS.md`: TDD for `src/model` and `src/data`; `npx jest`, `npx tsc --noEmit` and `npx expo lint` before declaring anything done; no server writes except through `scripts/` scope guards; demo-only app testing; never EAS simulators.
- Navigation stays the `@expo/ui` `NavigationStack` in `src/Root.tsx`. The conflict editor is a sheet over the current screen, like `CardDetailsSheet`. There is no new route.

## Approaches considered

| Approach | Trade-off | Verdict |
|---|---|---|
| A. Intent replay: persist every user action with its base and replay on the fresh server state | Keeps meaning for reorders, Clear and tag rename. Every action type needs serialization, replay and tests, and repeated edits pile up | Rejected alone |
| B. State comparison: persist base + local copy per object, three-way diff on sync | Simple, coalesces edits, fits the field-merge editor. Loses meaning for moves, deletes, creates, Clear and reorders | Rejected alone |
| **C. Hybrid: B for object fields, A for structural actions** | Each half where it fits. The list controller already keeps a base per dirty task (B). The Deck queue already carries a base per op (A) | **Chosen by the owner** |
| CRDT library (Automerge, Yjs) | Nextcloud stores plain VTODO and Deck JSON. The CRDT would be a second copy to reconcile | Dropped |

## Architecture

### Overview

```mermaid
flowchart LR
  UI[Screens and sheets] --> AC[AccountStore + TaskListControllers]
  UI --> BC[DeckBoardControllers]
  UI --> CS[ConflictSheet]
  AC --> SS[(SyncStore: SQLite)]
  BC --> SS
  AC --> CC[ConflictCenter]
  BC --> CC
  CS --> CC
  SCH[SyncScheduler] --> AC
  SCH --> BC
  NET[Connectivity] --> SCH
  AC --> CalDAV
  BC --> Deck
  M[src/model/merge] -.used by.-> AC
  DM[src/data/deck/merge] -.used by.-> BC
```

New modules (paths are starting points; the builder may refine names):

| Module | Layer | Role |
|---|---|---|
| `src/model/textMerge.ts` | model | Three-way text merge on tokens (words for titles and comments, lines for notes and descriptions). Returns merged text, or hunks with `base`, `mine`, `cloud` for overlaps |
| `src/model/merge.ts` | model | `mergeTask(base, mine, cloud)`: per-field rules (below). Returns `{ task, conflicts: FieldConflict[] }`. Pure, TDD |
| `src/data/deck/merge.ts` | data | `mergeCard`, `mergeBoardProps`, `mergeStackProps`, `mergeLabelProps`, `mergeComment` with the same contract |
| `src/data/sync/store.ts` | data | `SyncStore` interface: `get`, `scan(prefix)`, `batch(puts, deletes)` (atomic), plus `MemorySyncStore` |
| `src/platform/syncStore.ts` | platform | `SqliteSyncStore` on `expo-sqlite` (`openDatabaseAsync('forgor-sync.db')`, one table `records(key TEXT PRIMARY KEY, value TEXT)`, account-namespaced keys, `withTransactionAsync` for `batch`) |
| `src/data/sync/conflicts.ts` | data | `ConflictCenter`: persisted conflict records, subscribe/snapshot, `resolve(id, resolution)` dispatching to the owning controller |
| `src/data/sync/scheduler.ts` | data | `SyncScheduler`: triggers, ordering across lists, transfers and boards, backoff, online/offline status |
| `src/data/sync/connectivity.ts` | data | `Connectivity` interface (`online: boolean \| undefined`, `subscribe`), plus a manual implementation for demo and tests |
| `src/platform/connectivity.ts` | platform | `expo-network` implementation |
| `src/data/collections.ts` | data | `CollectionController`: task-list collection fields (name, colour, order, icon) with base and local copies, plus queued create and delete. Replaces the immediate writes in `features/home/operations.ts` |
| `src/data/transfers.ts` | data | Move orchestration and transfer records extracted from `accountStore.ts` (backlog G3) and made queueable offline |
| `src/data/deck/ops.ts`, `src/data/deck/executor.ts` | data | Serializable Deck ops, pure optimistic transforms and the executor (backlog G2) |
| `src/platform/clipboard.ts` | platform | `copyText` on `expo-clipboard` (replaces deprecated RN `Clipboard`) |
| `src/features/conflicts/` | features | `ConflictSheet`, the row components and `useConflictPrompt` (auto-open gate) |
| `src/ui/editingActivity.ts` | ui | Counter that text fields and details sheets register with. The conflict sheet opens only at zero |
| `src/data/demo/faults.ts` | data | Demo network switch, scripted cloud edits, fail-next-move and hide-a-list hooks (backlog item 1) |

### Persistence (SyncStore)

One SQLite file `forgor-sync.db`. Keys are prefixed with the account namespace (`accountNamespace`, already used by `localMeta.ts`), so accounts never mix. Demo, Jest and the Node scripts use `MemorySyncStore`. All writes for one logical change go through one `batch` (one transaction). Values are JSON wrapped in `{ v: 1, value }`; an unknown version is ignored. A corrupt record blocks sending for its owner, as move records do today, rather than guessing.

Record families (`<ns>/` omitted):

| Key | Value | Written when |
|---|---|---|
| `lists` | Cached `TaskListInfo[]` from the last discovery, plus per list `{ base, local, op }` for collection fields | Discovery, list edits |
| `task/<listUrl>/<uid>` | `{ base?: { url, etag, ics }, local?: Task, deleted?: { reason: 'user' \| 'clear' }, dirty, rev, uncertain?: Task[], acknowledged?, filename? }` | Every local change, write and refresh result for that task |
| `kept/<listUrl>/<id>` | `KeptTitle` | Kept titles (they now survive restarts) |
| `transfer/<id>` | Queued or running move `{ from, to, rootUid, uids, url?, state }` (replaces `transfer.v1.*` in `LocalMeta`'s store; migrate on first read) | Move queued, progressed, finished |
| `boards` | Cached `DeckBoard[]` | Board listing |
| `board/<id>` | Confirmed `{ board, stacks }` snapshot | Each confirmed commit or refresh |
| `deckop/<boardId>/<seq>` | Serializable op (below) | Enqueue, coalesce, completion (deleted) |
| `deckids/<boardId>` | Temporary id → server id map | Create confirmations |
| `comments/<cardId>` | Last listed comments, plus the unsent draft and its revision | Listing, draft edits |
| `due` | Cached due items | Due refresh |
| `conflict/<id>` | `Conflict` record | Detection, resolution (deleted) |

**Write ordering.** A local change updates memory, then persists its records before the worker may send it. Before every PUT, the candidate payload is persisted as `uncertain` (that mechanism already exists in memory). A crash between a successful PUT and the persisted new base then shows up as a 412 whose fresh version matches a candidate, so it continues rather than conflicting. Deck ops are deleted from the store only after their commit is applied and persisted.

**Cold start.** `AccountRuntime` hydrates `AccountStore`, the controllers, the `ConflictCenter` and the due cache from the `SyncStore` before any request. Then the scheduler runs. `loadedOnce` becomes true from the cache, and a list or board that was never cached shows its loading state as today.

**Sign-out and account switching.** Sign-out with pending work keeps the existing discard confirmation. Discard clears the namespace. A same-account sign-in resumes from the store.

### Connectivity and scheduling

`SyncScheduler` owns every sync trigger. It runs when connectivity goes from offline (or unknown) to online, when the app comes to the foreground (the platform side passes `AppState` in), after local edits (debounced by 300 ms; controllers already kick their own workers, and the scheduler coordinates cross-object order), on pull-to-refresh, and on a backoff timer (5 s, doubling to 5 min) while offline failures leave work pending.

`WriteSession` stays responsible for 401 pauses. An offline error during a write no longer raises the write banner. The worker stops with the work still dirty, and the scheduler marks `offline: true`. `errorCategory(err) === 'offline'` already classifies this. Screens show the existing `offline` state as the quiet status line "Offline · N changes waiting" instead of an error banner. Other failure categories keep today's banners and refusals.

**Run order** in one scheduler pass (each step skips what has no work):

1. Collection ops: list create (MKCALENDAR at a slug chosen locally, so tasks of a new list already know their URL), field PROPPATCHes, deletes.
2. Discovery and ctag listing. This detects lists deleted or made read-only in the cloud.
3. Per list: refresh, then flush. A 412 or a refreshed base goes into the merge.
4. Queued transfers, in FIFO order.
5. Boards: listing, then per board with pending ops flush the queue (each op GETs, merges, writes), then refresh.
6. Due items.

Containers created offline gate their contents. A list controller whose list has no server copy yet holds its writes until the collection create commits. A board created offline (temporary negative id, as cards and stacks already have) holds its queue until the board create commits and the id is mapped.

### Tasks: state-based merge

`TaskListController` keeps its model. `server` is the base, `ui.tasks` is local and `dirty` marks changes. It gains:

- **Hydration and persistence** of the per-task records above.
- **Merge on conflict.** Today `applyConflict` takes the server version. After the change, a 412 (or a refresh that finds a newer server version under a dirty task) runs this in order:
  1. Check the uncertain candidates: if one matches, continue as today.
  2. `mergeTask(base.task, local, fresh.task)`.
  3. Without conflicts, the merged task becomes local, the base becomes fresh, and the payload is `updateTodoIcs(fresh.ics, fresh.task, merged)`, so unknown cloud properties survive. Write with `If-Match: fresh.etag` and loop on another 412.
  4. With conflicts, the auto-merged fields apply now. The conflicted fields keep the local value for display, the task is **held** (like a refusal, it is not sent and its subtasks wait if it is an unsent create), and a `Conflict` is recorded.
- **Existence cases.** Edited locally and gone in the cloud records `editedDeleted`. Deleted locally (DELETE 412) where the cloud changed something Forgor shows records `deletedEdited`. If the cloud only changed `sortOrder`, unknown properties or stamps, the delete goes ahead automatically. A local delete with `reason: 'clear'` where the cloud reopened the task or added an open child is skipped automatically, with a notice (#24).
- **Structural checks after refresh.** These run when a refreshed listing contains cloud tasks whose parent is deleted locally (#18), local creates whose parent is gone in the cloud (#17), or a parent cycle after merging (#20). The model already displays cycles safely; the check records a conflict on the local task's parent.

`sameFields` moves next to `mergeTask` as the shared field-equality helper.

### Task field merge rules (`mergeTask`)

Each field uses three-way logic: equal sides → that value; only one side changed → that side; both changed differently → the rule below.

| Field(s) | Both changed differently |
|---|---|
| `title` | Text merge on words (whitespace kept as tokens). Non-overlapping → auto. Overlap → `text` conflict |
| `notes` | Text merge on lines. Overlap → `text` conflict |
| `due`, `start`, `recurrence` as one **schedule** unit | `scalar` conflict on the unit. Compare instants by epoch and dates by string, so a time zone form change is not a difference. Both advancing the same occurrence gives equal values and merges automatically (#7) |
| `completed`, `completedAt` | A boolean cannot conflict three-way (both sides flipping means the same value). When both are completed, keep the cloud's `completedAt`. A recurring completion shows up as a schedule change, so #8 conflicts through the schedule unit |
| `tags` | Never conflicts: set merge by `tagKey`. Result = base minus removals on either side, plus additions on either side. Cloud order and spelling first, local additions appended |
| `url` | `scalar` conflict |
| `parentUid` | `scalar` conflict ("Parent"). Moving under a task the cloud deleted is the existence case #17 |
| `sortOrder` | Never conflicts: local wins if it changed, else cloud |
| `createdAt`, `modifiedAt`, unknown properties | Always cloud |

This updates the earlier catalogue: #6 (completed vs reopened) and #34 (done vs undone) are always automatic, because with a base a boolean cannot diverge.

### Lists (collections)

`CollectionController` holds `TaskListInfo` bases plus local fields for name, colour, order and icon, and queued `create` and `delete` intents. Name, colour and icon use scalar three-way and conflict when both changed. Order never conflicts (local wins if changed). Remote changes come from discovery.

- **Create:** pick the slug locally (as `createList` does today) and MKCALENDAR when online. A 405 or 409 for a taken slug means choose another slug and rewrite the queued URLs of its tasks before they are sent.
- **Delete:** at sync, compare the cloud list's ctag and tasks with the base. If the cloud added or changed tasks Forgor didn't know, record `containerDeleteChanged` (#29); otherwise DELETE.
- **Gone in the cloud:** a list deleted in the cloud with pending local work records `containerGone` (#28), with options to recreate it (a new MKCALENDAR, then all local tasks sent as creates) or discard (texts available to Copy).
- **Read-only:** a list that became read-only with pending work records `readOnly` (#30), with options Discard and Copy. The existing blocked-list path is folded into this conflict.

The icon keeps its dead-property path and local fallback.

### Moves between lists

`src/data/transfers.ts` takes over `moveTask`, `transfer`, `planMove`, `readAgain` and the records (backlog G3), keeping its tests. Offline, a move updates both controllers optimistically: the subtree leaves the source and appears at the end of the target, marked as arriving. It persists a transfer record with state `queued`.

When the scheduler runs it:

1. Flushes field edits of the subtree in the source first (normal merge path).
2. Runs today's reserved MOVE sequence. A source object missing in the cloud records `editedDeleted` for that task. A task the cloud already moved to the same target merges automatically. A task the cloud moved to a different list records `moveClash` (#22).
3. Places the task.

Subtasks the cloud added or removed travel as they are at run time (#23). The existing locks, recovery reads and partial-move notices stay.

### Deck: one serializable queue

`DeckBoardController` keeps its public API and its single FIFO worker (backlog G2). Ops become plain data in `ops.ts`, with a pure `applyOp(state, op)` for the optimistic view and an executor that performs the requests:

```ts
type DeckOp =
  | { kind: 'createCard'; tempId; stackId; title; order; fields }
  | { kind: 'editCard'; cardId; base: DeckCard; fields: Partial<{ title; description; duedate; done; labels: number[] }> }
  | { kind: 'moveCard'; cardId; base: DeckCard; stackId; index }
  | { kind: 'archiveCard' | 'deleteCard'; cardId; base: DeckCard }
  | { kind: 'createStack'; tempId; title; order } | { kind: 'renameStack'; stackId; base; title }
  | { kind: 'moveStack'; stackId; index } | { kind: 'deleteStack'; stackId; base: DeckStack }
  | { kind: 'createLabel'; tempId; title; color } | { kind: 'updateLabel'; labelId; base; patch }
  | { kind: 'deleteLabel'; labelId }
  | { kind: 'updateBoard'; base; patch } | { kind: 'archiveBoard' | 'deleteBoard'; base }
  | { kind: 'createBoard'; tempId; title; color }   // queued by the board-list owner
  | { kind: 'addComment'; cardId; message; draftRev } | { kind: 'editComment'; cardId; commentId; base: string; message }
  | { kind: 'deleteComment'; cardId; commentId };
```

- **Coalescing.** Enqueueing `editCard` for a card whose last queued op is a not-yet-running `editCard` merges the fields and keeps the earliest base. Label assign and unassign become the `labels` field, so a label set merges like tags.
- **`editCard` run:** GET the card, then `mergeCard(base, mine, fresh)`. Title and description use text merge (words and lines), `duedate` is scalar (normalised as `deckDueInfo` does), `done` follows truthiness as a boolean with the cloud's timestamp when both are done, and `labels` is a set merge by id. Without conflicts, write the full PUT from fresh plus the merged fields. That keeps start date, owner, assignees, colour and archived from fresh (#42); labels go through assign and unassign calls. A conflict holds the op (later ops on that card wait, other cards continue) and records a `fields` conflict. A card archived in the cloud gives `editedDeleted` with options Unarchive and Apply or Keep Archived (#39). A card gone in the cloud (absent after a board re-read) gives `editedDeleted` with Restore, which creates a new card with the merged fields and labels in its column or the first column, or Accept (#40).
- **`moveCard` run:** a fresh `stackId` equal to the base's moves the card. One equal to the target is already done. A different one records `moveClash` (#37). A target column gone in the cloud records `containerGone` (#41). The done-column side effects stay as today.
- **Deletes:** when the fresh card differs from the base in any field Forgor shows, `deleteCard` records `deletedEdited`. `deleteStack`, `deleteBoard` and `archiveBoard` check for cloud cards not in the base, which gives `containerDeleteChanged` (#44, #47).
- **Labels:** `createLabel` or `updateLabel` to a title the board already has, matched by `tagKey`, adopts or merges into the existing label (#45; the merge logic exists in `labels.ts`). A local assignment of a label deleted in the cloud records `labelGone` (#36): recreate the label (same title and colour) or drop it.
- **Board and column fields:** title and colour use scalar three-way against fresh values. Order never conflicts.
- **Comments:** `addComment` never conflicts, unless the card is gone (`containerGone`, with Copy and Discard, #50). `editComment` three-way merges `base`, the local message and the fresh message on words; an overlap records `text`. Gone in the cloud records `editedDeleted` (post as a new comment, or discard). The existing rule "never auto-resend a POST with uncertain delivery" stays: such an op is held with the current warning, not retried.
- **Tag rename everywhere** goes through each board controller's queued label ops instead of direct API calls. `editLabelEverywhere` becomes a planner that returns ops. Boards without a mounted controller get one from the cache.

`advanceQueuedBases`, `changedOnServer` notices and the "saved on top of the latest version" message are replaced by the merge.

### Conflict model and ConflictCenter

```ts
type ConflictOwner = { kind: 'list'; url: string } | { kind: 'collections' } | { kind: 'board'; id: number } | { kind: 'transfer'; id: string };

interface Conflict {
  id: string;            // stable: owner + object + kind
  owner: ConflictOwner;
  object: { type: 'task' | 'list' | 'card' | 'stack' | 'label' | 'board' | 'comment'; key: string; title: string; where: string };
  kind: 'fields' | 'editedDeleted' | 'deletedEdited' | 'orphan' | 'moveClash' | 'containerGone'
      | 'containerDeleteChanged' | 'labelGone' | 'readOnly';
  fields?: FieldConflict[];      // kind 'fields'
  options?: ConflictOption[];    // the other kinds: two or three named choices, the first one is "mine"
  detail?: { affected?: string[]; texts?: string[] };  // e.g. new children, texts available to Copy
  detectedAt: string;
}

interface FieldConflict {
  field: string; label: string;              // e.g. 'title', 'Title'
  type: 'scalar' | 'text';
  base: unknown; mine: unknown; cloud: unknown;
  hunks?: TextHunk[];                        // type 'text': merged-ok runs and conflicting runs
}

type Resolution =
  | { kind: 'fields'; choices: Record<string, 'mine' | 'cloud' | { text: string }> }
  | { kind: 'option'; option: string };
```

The `ConflictCenter` persists conflicts, exposes `snapshot.conflicts` sorted by `detectedAt`, and routes `resolve` to the owner. Owners register resolvers at construction. The owner applies the resolution as an ordinary local change: it sets local fields, unholds the item and kicks the worker. A resolution that fails because the cloud changed again simply produces a new conflict. Discarding a list, board or account removes its conflicts. Conflicts count toward `pending`.

Field values are rendered by the UI through per-field formatters (dates through the existing date formatting, tags as text). The center stores raw values only.

### Conflict editor (functional, not polished)

- **`ConflictSheet`**, mounted once in `Root.tsx` over the navigation stack, is built from `ui/details` frame pieces (Cancel/Done header, inset grouped sections). One section per conflict: a header with the object's title and where it lives ("Reminders › Groceries" or "Board › Column"), then:
  - `scalar` fields: one row each with "Mine:" and "Cloud:" values and a segmented `Picker` (Mine / Cloud).
  - `text` fields: the auto-merged text as a preview. For each conflicting hunk, a row showing the base, mine and cloud snippets with a Picker (Mine / Cloud / Both). Then a multiline field holding the resulting text, editable (the three-way merge result). Changing a hunk choice regenerates the field unless the user has edited it.
  - The other kinds: a Picker over the named options, with affected items and Copy buttons for texts.
- **Done** applies the resolutions it has. Unresolved sections stay. **Later** closes the sheet.
- **Auto-open** (`useConflictPrompt`): the conflict count grew, and `editingActivity` is zero (no focused title field, no details, settings or card sheet open). Otherwise it waits until both hold. Home's ••• menu gets "Resolve Conflicts (N)" while any exist. A conflicted task or card row shows the `exclamationmark.triangle` symbol in its trailing area.
- Follow the List row button rules in `docs/expo-ui.md`: borderless buttons, and Copy never discards.

### Demo

`src/data/demo/faults.ts` gives the demo a `ManualConnectivity` and fault hooks used by both memory servers: the CalDAV memory store and the Deck memory server throw the same offline `TypeError` as `fetch` while the switch is off. Home's ••• menu shows a **Demo** submenu only in demo mode:

- **Go Offline / Go Online**
- **Simulate Cloud Edits.** A scripted set aimed at the items the user has pending, so each conflict kind can be produced. It changes words in the title of the first dirty task (an overlapping edit), deletes the second, changes the schedule of a third, edits the description of a dirty card, moves a dirty card to another column, deletes a column with a queued card move and archives a card with a pending edit. With nothing pending it edits a few items so auto-merge shows up after the user's next edits.
- **Fail Next Move** and **Hide a List** (backlog item 1). These exercise Move Results, Retry Move, List Unavailable and Home recovery.

Test-only instrumentation of the memory stores moves into test helpers (G10). The demo hooks above are product code and stay in `src/data/demo/`.

## Cleanup (backlog and TODOs)

Do these first, so the sync work lands on clean modules. G2, G3 and G10 are partly absorbed by the sync work as noted.

| Item | Done as |
|---|---|
| Demo fault hook | `faults.ts` above |
| Automatic scrolling to drafts | Re-check `@expo/ui` 58.2 for a list scroll-position API. If one exists, scroll to an off-screen draft. Otherwise record it as an upstream limit in `docs/expo-ui.md` and drop it from the backlog |
| Deprecated `Clipboard` | `src/platform/clipboard.ts` on `expo-clipboard`, in all three screens and their tests |
| G1 | Split `TaskListScreen`, `ListPanel`, `TaskListToolbar`, `TaskRow`, `SmartScreen`, `HomeScreen`, `Editor` into smaller components. Share row bindings (`useRowActions`/`useSmartRows`), notice selection (`NoticeAlert`) and confirmations |
| G2 | Serializable Deck ops, executor and transforms (above), plus label commands and comment recovery in the same queue |
| G3 | `transfers.ts` (above) |
| G6 | Share field retirement timers between `useKeyboardHandoff` and `CardEntry`. Extract board preferences, page selection and column layout from `DeckBoardScreen` |
| G7 | One local date formatting module in `src/ui` (or `src/model/due.ts` for pure parts), with wording left in the screens |
| G8 | Extract styles and layout observers from `DescriptionEditorDom.tsx` |
| G9 | Split `queries.ts` into date helpers, search and query composition, and isolate persistence in `data/local` (`LocalMeta`) |
| G10 | Shared CalDAV fixtures and explicit request gates for tests. Test fault injection moves into test helpers |

Every extraction keeps the existing behaviour tests green. At the end `docs/backlog.md` lists nothing (or only items that are blocked upstream, with the reason).

## Decisions on the review questions

These are settled by the builder-side review without the owner. The follow-up revisits them.

8. **Uncertain Deck creates (card, column, tag, board).** After a transport failure on a create POST, re-list the container (the stack for a card, the board for a column or tag, the board list for a board). An item that is not in the confirmed state, has the same title (and same colour for tags and boards) and was created at or after the op was first attempted is **adopted**: its temporary id maps to it. Without a match the POST did not commit and is resent. HTTP rejections follow rule 10. Comments keep their manual "may already be posted" rule.
9. **Queued moves between lists.** An offline move shows the subtree at the end of the target, dimmed and marked "Moving". The moved subtree is **locked**: edits, deletes and completion on it are refused with "This reminder is still moving. You can edit it once it has synced." Both lists otherwise stay fully editable. Moving a queued subtree again updates the queued record's target, and moving it back to its source cancels the record. `moveTask` resolves at once with `placement: 'queued'`. Move Results shows a queued move as pending, not as failed.
10. **Non-offline Deck failures** now follow the task rules instead of dropping the op. Transient failures (5xx other than the readable Deck refusals, 429, timeouts) keep the op and retry with the scheduler's backoff. Permanent refusals (400, 403 for a present item, Deck's readable 500s such as "This board is archived.", and transient failures after 5 attempts) **hold** the op. The board snapshot lists held ops as `refused: { opId, message }[]`, and the board screen offers Retry and Discard as task lists do. Discard rolls back the optimistic state. A 403 or 404 for a missing item goes through the existence cases.
11. **Board caching.** A full sync (launch, foreground after at least 5 minutes, Home's pull-to-refresh) reads the board list and fetches stacks for every board whose `lastModified` differs from the cache. So every non-archived board is cached and usable offline, including in tag views and tag rename everywhere. The cost stays one stack request per changed board.
12. **Editing held items.** Items held on a conflict stay editable. A conflict stores `base` and `cloud`. Its "mine" side is always read from the current local state, so later edits show up in the editor and are what Keep Mine applies. A new edit never resolves a conflict on its own. In the Deck queue, a held op holds later ops that reference the same card, ops that delete or archive that card's column, the deletion of a tag the card carries, and board archive or delete. Ops on other cards keep running.

## Appendix: conflict catalogue

"Auto" merges without asking. "Editor" records a conflict of the named kind. Each case means changed offline on the phone and changed in the cloud since the stored base.

### Reminder fields
| # | Case | Result |
|---|---|---|
| 1 | Different fields changed | Auto, per field |
| 2 | Same field, same new value (also the same instant in another time-zone form) | Auto |
| 3 | Title changed on both sides | Auto if the word changes don't overlap, else Editor `fields` (text) |
| 4 | Notes changed on both sides | Auto if the changed lines don't overlap, else Editor `fields` (text) |
| 5 | Due, start and repeat as one unit, changed on both sides | Editor `fields` (scalar) |
| 6 | Completed on one side, reopened on the other | Auto (a boolean cannot diverge three-way); both completed keeps the cloud's `completedAt` |
| 7 | Recurring task, both sides advanced the same occurrence | Auto (equal) |
| 8 | Recurring task completed on one side, rule or dates changed on the other | Editor `fields` (schedule) |
| 9 | Tags | Auto, set merge |
| 10 | URL changed on both sides | Editor `fields` (scalar) |
| 11 | Parent changed to different parents | Editor `fields` (scalar) |
| 12 | Order among siblings | Auto, local wins if changed |
| 13 | Properties Forgor doesn't edit | Auto, cloud |

### Reminder existence and structure
| # | Case | Result |
|---|---|---|
| 14 | Edited here, deleted in the cloud | Editor `editedDeleted`: Restore with My Edits / Accept Deletion |
| 15 | Deleted here, edited in the cloud | Editor `deletedEdited`: Delete Anyway / Keep Cloud Version. Auto delete if the cloud only changed order, stamps or unknown properties |
| 16 | Deleted on both sides | Auto |
| 17 | Created here under a parent the cloud deleted | Editor `orphan`: Restore Parent / Make Top-Level / Discard |
| 18 | Deleted here, cloud added children | Editor `deletedEdited`, listing the new children |
| 19 | Parent completed here, cloud added an open child | Auto, the child stays as the cloud has it |
| 20 | Each side made one of A and B the child of the other | Editor `fields` on the local task's parent |
| 21 | Moved to another list here, edited in the cloud | Auto: field merge, then MOVE |
| 22 | Moved to different lists on each side, or moved here and deleted in the cloud | Editor `moveClash` / `editedDeleted` |
| 23 | Moved here while the cloud added or removed subtasks | Auto, the current subtree moves |
| 24 | Clear Completed or smart-result delete here, cloud reopened the task or added an open child | Auto skip, with a notice |
| 25 | Tag renamed or deleted everywhere | Auto, applied to the items it covered when confirmed, as set merges |

### Lists
| # | Case | Result |
|---|---|---|
| 26 | Name, colour or icon changed on both sides | Editor `fields` (scalar) |
| 27 | List order | Auto, local wins if changed |
| 28 | Deleted in the cloud with pending local work | Editor `containerGone`: Recreate List / Discard (Copy) |
| 29 | Deleted here, cloud added or changed tasks | Editor `containerDeleteChanged`: Delete Anyway / Keep List |
| 30 | List became read-only | Editor `readOnly`: Discard (Copy) |
| 31 | Created here with the same name as a list created in the cloud | Auto, both kept |

### Deck cards
| # | Case | Result |
|---|---|---|
| 32 | Title or description changed on both sides | Text merge, as #3 and #4 |
| 33 | Due date changed on both sides | Editor `fields` (scalar) |
| 34 | Done on one side, undone on the other | Auto (as #6) |
| 35 | Tags (labels) | Auto, set merge by id |
| 36 | Tag assigned here, tag deleted in the cloud | Editor `labelGone`: Recreate Tag / Drop It |
| 37 | Moved to different columns on each side | Editor `moveClash` |
| 38 | Order within a column | Auto, local order |
| 39 | Edited here, archived in the cloud | Editor `editedDeleted`: Unarchive and Apply / Keep Archived |
| 40 | Edited here, deleted in the cloud; or deleted here, edited in the cloud | Editor `editedDeleted` (Restore = new card) / `deletedEdited` |
| 41 | Created or moved here into a column or board the cloud deleted | Editor `containerGone`: Recreate Column / Discard |
| 42 | Fields Forgor doesn't edit (start date, assignees, attachments, colour) | Auto, cloud |

### Columns, tags, boards, comments
| # | Case | Result |
|---|---|---|
| 43 | Column renamed on both sides | Editor `fields`. Column order: Auto |
| 44 | Column deleted on one side, cards added or moved into it on the other | Editor `containerGone` / `containerDeleteChanged` |
| 45 | Tag created or renamed here to a name the cloud already has | Auto, merged into that tag |
| 46 | Tag name or colour changed on both sides | Editor `fields` |
| 47 | Board name or colour on both sides; board archived or deleted on one side with pending changes on the other | Editor `fields` / `containerGone` / `containerDeleteChanged` |
| 48 | Lost edit or manage rights on a board | Editor `readOnly` |
| 49 | Own comment edited on two devices, or edited here and deleted elsewhere | Editor `fields` (text) / `editedDeleted` |
| 50 | New comment on a card deleted in the cloud | Editor `containerGone`: Copy / Discard |

Local-only data (groups, smart lists, view preferences) never conflicts.

## Docs to update at the end

- `docs/features.md`: offline behaviour, the conflict editor and the limits (the Deck race window, no sync while closed). Remove the "Restarting loses…" and "Sync needs connectivity" limits.
- `docs/architecture.md`: the new modules, the data flow and local storage (`forgor-sync.db`).
- `docs/behaviour-rules.md`: the merge rules and the editor gate.
- `docs/nextcloud-api.md`: replace the recovery policy's "Do not add a general three-way merge" with the new policy.
- `src/model/CONTRACT.md`: `merge.ts` and `textMerge.ts`.
- `docs/development.md`: the demo menu for phone checks.
- `docs/backlog.md`: emptied.

Then delete this spec and its plan (owner rule).

## Left to the builder

- Exact file splits inside the G1, G6, G7, G8 and G9 refactors.
- Whether the text merge uses `node-diff3` (MIT, TypeScript, ESM; add it to Jest's `transformIgnorePatterns`) or a small in-repo diff3. Use the library unless it fails under Jest or Metro.
- Record batching and debouncing details, as long as the write-ordering guarantees hold.
- The exact demo scripted edits, as long as each conflict kind is reachable.
- Field formatter wording in the editor.

## Calls made without the owner (review in the follow-up)

1. Booleans (done or completed) never conflict. Only the recurring schedule can.
2. Local sort order always wins, and tag sets always merge.
3. Restoring a card deleted in the cloud creates a new card. It does not undelete through PUT, which is undocumented behaviour.
4. Deletes go ahead without asking when the cloud only changed order, stamps or unknown properties.
5. The conflict editor is a sheet, not a route, and opens only when no field or sheet is active.
6. The cleanup refactors happen before the sync work, on the same branch.
7. The Clear and smart-result delete recheck skips tasks reopened in the cloud automatically, with a notice.
