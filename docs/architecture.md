# Architecture

## Code map

`App.tsx` enters `src/Root.tsx`, which opens the device's workspace and owns the SwiftUI `NavigationStack`. Home opens task lists, smart results and boards. Smart results and boards open cards in a details sheet like the task details sheet (there is no card route); its edits are a draft until Done, and the description is edited in place as Markdown. Search stays on Home. This build keeps everything on the device: Nextcloud sync is being rebuilt (the account layer it replaced was last present at commit `51e68d8`).

| Directory | Responsibility |
| --- | --- |
| `src/model` | Pure TypeScript task trees, ordering, recurrence, queries, entities, three-way merges and VTODO codec ([contract](../src/model/CONTRACT.md)) |
| `src/data` | The local store (`store/`), the `Workspace` the screens use (`workspace.ts`), device metadata interfaces (`local/`), persistence and the sync building blocks kept for the engine (`sync/`), CalDAV (`caldav/`), the Deck client and memory server (`deck/`), and the in-memory demo data (`demo/`) |
| `src/platform` | SecureStore, the SQLite stores (`syncStore.ts` for `forgor.db`, `localMeta.ts`), removal of earlier versions' data (`legacyData.ts`), network state, foreground events, clipboard and native link opening |
| `src/features` | Home, lists, smart results, Deck (with the TipTap Expo DOM component in `deck/editor`), the narrow sources the screens read through (`sources.ts`), and the sign-in screen and conflict editor kept for the sync engine (not mounted) |
| `src/ui` | Shared SwiftUI components, theme, editing interactions, `WorkspaceContext` and `useQuery` |

The Node scripts reuse the model and data layers, so both stay free of platform and UI imports. See the [API reference](nextcloud-api.md) for wire formats.

### Data layer modules

Paths start at `src/data/`.

| Area | Modules |
| --- | --- |
| Store | `store/localStore.ts` (`LocalStore`: normalized tables of rows, `transact`, `subscribe`, `hydrate` and `persisted`), `store/types.ts` (tables, rows and their `sync` metadata), `store/indexes.ts` (tasks by list, columns and cards by board, labels), `store/lists.ts` and `store/boards.ts` (the edits, as functions over a transaction), `store/selectors.ts` (memoized reads: `selectLists`, `selectListTasks`, `selectBoards`, `selectDueCards`) |
| Sessions | `store/listSession.ts` (`ListSession`: one list screen's tasks from the store plus its view state), `store/boardSession.ts` (`BoardSession`: one board's columns, cards, labels, comments and drafts) |
| Workspace | `workspace.ts` (`Workspace`: the store, one session per list and board, `existingBoardSession`, list and board creation and deletion, moves between lists, tag edits everywhere, the device `LocalMeta`, the conflicts, and `connect`/`disconnect`/`sync` for one backend) |
| Engine | `engine/engine.ts` (`SyncEngine`: one pass, a step per part the adapter has, the conflict resolvers), `engine/lists.ts` (the listing and the lists' creates, field changes and deletes; list conflicts #26–#30), `engine/tasks.ts` (reads, three-way merges, creates, updates and deletes), `engine/moves.ts` (moves between lists of one backend, #21–#23), `engine/holds.ts` (reminder conflicts and their resolutions), `engine/copies.ts` (the copy a complex reminder conflict makes, decision 13), `engine/boards.ts` (the boards step: the board listing, adoption of uncertain board creates, rights (#48), the boards' own creates, field changes, archives and deletes, and board conflicts #47), `engine/contents.ts` (the cards step: each listed board whose token changed or that has changes to send is read, reconciled and pushed), `engine/columns.ts` and `engine/labels.ts` (columns #43–#44 and tags #45–#46: reconcile, creates, renames, order, deletes), `engine/cards.ts` (card merges over a fresh read, one full PUT, tag calls, archive, delete, the copy of decision 13, #39–#40), `engine/cardMoves.ts` (card moves between columns and within one, #37, #38, #41), `engine/comments.ts` (comment reads, edits, deletes and new comments posted once, #49, #50), `engine/boardHolds.ts` (column and tag conflicts and the `board:<id>` resolver), `engine/contentRows.ts` (what the boards and cards steps share: decision 8's adoption, which rows a push sends, decision 10's attempt count), `engine/types.ts` (the rows' `ListSync`, `TaskSync`, `BoardSync`, `ColumnSync`, `LabelSync`, `CardSync` and `CommentSync`), `engine/rows.ts` (the task table grouped by list, server list and MOVE target once per committed table, so a pass doesn't scan it per list) |
| Backends | `backends/types.ts` (`BackendAdapter`, `ListsBackend`, `BoardsBackend`, `WriteResult` outcomes), `backends/outcome.ts` (errors to outcomes), `backends/nextcloud/` (`createNextcloudAdapter`, `createListsBackend` over CalDAV, `createBoardsBackend` over the Deck client; `includeList` and `includeBoard` limit what is listed), `backends/demo.ts` (the same lists and boards parts over the memory fakes and `MemoryDeckServer`) |
| Kept for the sync engine | `sync/` (`SyncStore`, `WriteBehind`, which the store persists through, `ConflictCenter`, `SyncScheduler`, connectivity), `caldav/`, `deck/client.ts`, `deck/transport.ts`, `deck/raw.ts`, `deck/merge.ts`, `deck/labels.ts` (`planLabelEdit`), `deck/memoryServer.ts`, `taskConflicts.ts`, `structure.ts`, `memoryStore.ts`, `session.ts`, `loginFlow.ts`, `account.ts` |

## Architecture and data flow

1. `App.tsx` → `src/Root.tsx` removes what earlier versions kept on the device (`platform/legacyData.ts`), opens a `Workspace` over `forgor.db` (namespace `device`, `platform/syncStore.ts`) and the device `LocalMeta` (`createDeviceMeta`), and waits for `workspace.start()` (every saved row loaded) before Home's first render; a store that can't be read shows Try Again. Root provides the workspace through `ui/WorkspaceContext.tsx` and owns the SwiftUI NavigationStack. Under `src/features/`, `home/HomeScreen.tsx` leads to `tasks/TaskListScreen.tsx`, `smart/SmartScreen.tsx` and `deck/DeckBoardScreen.tsx`. Boards and due results open cards in `deck/CardDetailsSheet.tsx`, a sheet over the current screen built from the same frame as the task details sheet (`ui/details/`); its edits are a draft until Done. `deck/CardDescriptionField.tsx` shows the description read-only through the TipTap bridge in `deck/editor/` and edits it as raw Markdown. Lists, groups, boards and tags are edited in Settings sheets built on `ui/details/SettingsSheet.tsx` (`home/Editor.tsx`, `deck/BoardSettings.tsx`, `home/TagSettings.tsx`), opened from the gears in Home's Edit mode and from the list and board ••• menus. Tag renames and deletions apply across lists and boards (`Workspace.editTag`, in one transaction).
2. Screens read through narrow sources (`features/sources.ts`): `ListSource` (a `ListSession`), `AccountSource` (`accountSourceOf(workspace)`: the lists, every task, list edits and moves) and `BoardsSource` (`boardsSourceOf(workspace)`: the boards and their `BoardSession`s). Reactive reads use `useQuery(selector)` over the store (`ui/useQuery.ts`), which re-renders only when the selected value changes.
3. Every edit is one `LocalStore.transact`: the change applies in memory, the indexes are updated, subscribers are told at once, and the changed rows are marked for `WriteBehind` (`sync/writeBehind.ts`), which stores them as one batch, retried with backoff. A record is one row: key `<table>/<id>`, value `{ data, sync?, origin? }` (the `SyncStore` adds `{ v: 1, value }`). A record that can't be read is skipped at launch, kept as it is and never overwritten; `state.storage` says why. All ids, tasks included, are local opaque strings from `store.newId()`; a task's VTODO `uid` is data, unique only within its list (a move into a list that has it gets a new one, its children following).
4. Deleting a list, board or column cascades in its transaction (a list's tasks; a board's or column's columns, cards, labels, comments and drafts). For a deleted list or board the workspace also drops its session and its device metadata (a list leaves its group; preferences go). A deleted board's route and card sheet close without making it a new session (`Workspace.existingBoardSession`).

### Engine and adapters

A `BackendAdapter` (`src/data/backends/`) does a backend's I/O and wire formats and nothing else: it lists, reads and writes, and answers every write with a `WriteResult` outcome (`stale`, `gone`, `taken`, `refused`, `offline`, `auth`, `transient`). The `SyncEngine` (`src/data/engine/`) does the merging and the storing: it pulls the listed lists and their tasks, and the listed boards with their columns, tags, cards and comments, into the `LocalStore` as sync-source transactions, merges each row three ways against its `sync.base`, sends what changed (a request goes out only once what describes it is stored), and records conflicts in the workspace's `ConflictCenter` before it holds a row. A move between lists is a field of the row's state (its list differs from its server copy's), sent as a MOVE in the next pass. Boards have two steps after the lists: the boards step (`engine/boards.ts`) reads the board listing (a 404 means the server has no Deck app, and the step skips quietly) and sends the boards' own changes; the cards step (`engine/contents.ts`) reads each board whose token changed or that has changes to send, and pushes column and tag creates, renames and order, then card moves and the cards' other changes, then column and tag deletes, then the comments. Deck has no conditional writes, so every board, column, tag and card write reads the item fresh in the same pass and writes only what differs from that read; there is no op queue (decision 10, [recovery policy](nextcloud-api.md#client-recovery-policy)). `Workspace.connect(adapter)` (after `start`) makes the engine and a `SyncScheduler` that runs a launch pass, a pass after user edits (drafts excepted) and when the device comes online; `sync({ full })` asks for a pass, `disconnect()` stops passes and waits for the running one, and rows keep their sync metadata. One backend at a time; the app does not connect one yet. `npm run nc:lists` and `npm run nc:boards` run the engine against the real server ([Live scripts](live-scripts.md)).

The subsections below (Cold start, Sync passes, Conflicts) describe the account layer this build replaced; they return, rewritten, as the app connects the sync engine.

### Cold start

`AccountRuntime.start()` first restores the account from its records (`hydrate()`, before any request; `AccountStore.hydrate` in `accountCache.ts`), in this order: the conflicts; the lists (`coll/` records); the queued moves (they lock their subtrees); each list's tasks and kept titles; then each list's holds whose conflict is missing are released (`releaseOrphanHolds`, only once the conflicts could be read); then the cached due items. After the store come the board list (`boards`, `boardcreates`), and every board with queued ops gets its controller and hydrates; records of a temporary board no create knows are cleared. A list or board shows as loaded from its cache; one never cached shows its loading state. The scheduler's passes wait for the cold start (`ready`).

### Sync passes

`src/data/sync/scheduler.ts` owns every trigger and runs one pass at a time; a request during a pass queues one follow-up (full if any asked for it).

- **Triggers:** `start()` (the launch pass, full); connectivity going from offline or unknown to online; the app returning to the foreground (full when the last full pass is at least 5 minutes old); local edits (`noteEdit`, debounced 300 ms, skipped while the device is known offline); explicit `run` (pull to refresh, full); and a backoff timer, 5 s doubling to 5 min, after a pass that met an offline failure or left work stalled after a failure another try may get past (a task, list, queued move, board create or Deck write after a 5xx, 429 or timeout, a task conflict that couldn't be stored). A clean pass resets the backoff. Refused and held work waits for the user and arms nothing.
- **Run order:**
  1. The lists' own changes (`collections.flush`).
  2. Discovery and ctags.
  3. Each stale list read, then its writes sent.
  4. Queued moves in FIFO order, then list deletes that waited for them.
  5. Boards: the listing (a full pass also caches the stacks of every board whose `lastModified` changed), board creates, tag edits made without a listing planned again over this one, then each board with queued ops flushed and read.
  6. Due items.

  A failing step doesn't stop the others. A pass started only by an edit skips steps 5 and 6 while no Deck work waits.
- **Offline state:** the scheduler's snapshot `offline` is the one source for the status line. It is set by an offline failure of any request (`noteFailure`) or by the device being known offline, and cleared by a pass without one. `AccountStore.followSync` mirrors it into the account snapshot. Other failures stay their owners' banners and refusals; 401 pauses stay the `WriteSession`'s.
- **Reads outside the scheduler** are accepted readbacks through the same controllers: a task list reads itself when its screen mounts, List Settings' save refreshes the store, a board screen sends and reads its board when it mounts (Board Settings reads one never loaded), tag results read their boards, a due card opened from a smart result sends and reads its board to confirm the card, and Root re-reads the live boards after a tag edit. Pull to refresh on any screen runs a full pass first, then its own read or retry.

### Conflicts

`src/data/sync/conflicts.ts` (`ConflictCenter`) stores open conflicts as `conflict/<id>` records (id = owner, object and kind), publishes them sorted by detection time and routes `resolve` to the owner's registered resolver. Owners are a list (`TaskHolds` in `taskConflicts.ts`), the collections, a board (`deck/holds.ts`), the board list (refused board creates) and a queued move (`transferQueue.ts`). Kinds: `fields` (per-field `FieldConflict`s from `mergeTask` or `deck/merge.ts`), `editedDeleted`, `deletedEdited`, `moveClash`, `containerGone`, `containerDeleteChanged` and `readOnly` (rows of the retired `orphan` and `labelGone` are deleted at hydrate); the non-field kinds carry named options, affected items and texts to Copy. The center stores raw values; the UI formats them (`features/conflicts/format.ts`). A resolution is applied by its owner as an ordinary local change; if the cloud changed again it records a new conflict. Discarding a list, board or account drops its conflicts.

`features/conflicts/` holds the editor: `ConflictSheet.tsx` (Later/Done over one section of rows, ordered by kind), `ConflictRow.tsx` (status icon, title, `where · what happened` and the menu of choices with Copy), `draft.ts` (one choice per conflict, kept until Done or until the conflict's sides change), `useConflictPrompt.ts` (the auto-open gate over `ui/editingActivity.ts`) and `useHeldItems.ts` (held moves and cards for rows whose controller can't tell). Rows show `ui/components/HeldMark.tsx` (`exclamationmark.triangle`). The merge rules and the gate are in [Behaviour rules](behaviour-rules.md#sync-and-conflicts).

## Libraries

| Need | Choice | Why |
| --- | --- | --- |
| CalDAV discovery and reads | tsdav | Runs on Hermes; handles discovery, `REPORT` and `MKCALENDAR`. ts-caldav was rejected: its update rebuilds the whole ICS from its own model and drops unknown properties. |
| CalDAV writes, Deck | plain `fetch` | `If-Match`, `If-None-Match: *` and 412 stay explicit, and the body is exactly the codec's ICS. |
| iCalendar | ical.js | A component tree that keeps unknown properties, parameters and subcomponents, so the codec changes only what changed. |
| Sign-in | Login Flow v2 + `expo-web-browser` | The user signs in on the server's own page; the app only ever holds an app password (named "Forgor (iOS)" on the server). |
| Secrets | `expo-secure-store` | Key `nextcloud.account.v1`, `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`: not backed up, not synced. Signing out revokes the app password on the server, then deletes the key. |
| Rich text | TipTap v3 in an Expo DOM component | Deck stores Markdown and Expo Go supports the web editor. TipTap and `marked` are pinned together. |
| Text merge | `node-diff3` | Three-way diff on word or line tokens (`model/textMerge.ts`); identical changes on both sides are no conflict, and disjoint changes diff3 groups together (neighbouring lines or words) merge. |
| Offline records | `expo-sqlite` (async API, `withTransactionAsync`) | One `records` table; a batch is one transaction. |
| Connectivity, clipboard | `expo-network`, `expo-clipboard` | Both in Expo Go. `isConnected` and `isInternetReachable` may be undefined: unknown is not offline. Copy uses `setStringAsync` and never rejects. |

## Local storage

Two SQLite files hold every account's data on the device, each account under its own key namespace (`accountNamespace`); demo, Jest and the Node scripts use memory instead.

- `forgor-local-meta.db` (`platform/localMeta.ts`, `LocalMeta`): list groups, smart lists, list and board view preferences, recent tags and the list icon fallback. It survives sign-out. Board view and the selected column are remembered per board, by stack ID, because a column's position changes on reorder.
- `forgor-sync.db` (`platform/syncStore.ts`, `SqliteSyncStore` behind the `SyncStore` interface): unsent work, conflicts and the cache for an offline start, in one table `records(key, value)`. Values are JSON `{ v: 1, value }`; another version is ignored. Every read and write of the app goes through one queue on one connection, and `batch` (all puts, then all deletes) is one transaction, so one logical change is stored whole or not at all. Controllers write behind (`sync/writeBehind.ts`): everything marked in one turn is one batch, retried with backoff, and sending waits for it. A record that can't be read blocks sending for its owner (a list, a board, the board creates, the moves) and is never overwritten or guessed at; the status line says why.

| Key (namespace omitted) | Holds | Owner |
| --- | --- | --- |
| `coll/<list url>` | A list's last discovered `TaskListInfo` (base), fields changed here, a queued `create` or `delete`, its conflict state and the ctag its tasks were last fully read at | `collections.ts` |
| `task/<list url>/<uid>` | A task's server base (URL, ETag, ICS), local copy, delete reason, dirty flag and revision, uncertain payloads, hold | `taskListStorage.ts`, `taskRecords.ts` |
| `kept/<list url>/<id>`, `keptseq/<list url>` | Kept titles and their id counter | `keptTitles.ts` |
| `loaded/<list url>`, `due` | Lists read at least once (so an empty list shows as loaded); the cached due items | `accountCache.ts` |
| `transfer/<from>/<uid>/<to>` | A move between lists: queued, running or held | `transferRecords.ts` |
| `boards`, `boardcreates` | The last board listing; boards created here not yet created on the server, and their moves to the server id | `deck/boardList.ts` |
| `board/<id>`, `deckop/<board>/<seq>`, `deckids/<board>` | A board's confirmed state (board and stacks), its queued ops in order (10-digit sequence), the temporary id map | `deck/boardRecords.ts` |
| `comments/<board>/<card>` | A card's last comment listing and composer draft (the board is in the key: temporary card ids repeat across boards) | `deck/boardRecords.ts` |
| `tagedit/<time>-<random>` | A tag renamed or deleted everywhere without a board listing, replayed over the next one | `deck/tagEdits.ts` |
| `conflict/<id>` | An open conflict | `sync/conflicts.ts` |

URLs in keys are URI-encoded, so a list's prefix never matches another list's. A move record from before the `SyncStore` (`transfer.v1.*` in `LocalMeta`'s store) moves into it when first read. Discard (sign-out or switching accounts) clears the namespace; a restart or a renewed sign-in resumes from it. The `loaded/` marker is written only when the account's sync reads a list, so an empty list read only by its own screen shows its loading state after an offline restart.

The list icon is the dead property `{urn:forgor}list-icon` with a local fallback (some servers may refuse dead properties).
