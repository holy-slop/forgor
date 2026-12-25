# Local-first part 4: Deck boards in the sync engine — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sync device boards, columns, cards, tags and comments with Nextcloud Deck and the demo server through the part 3 sync engine. Every rule the owner settled on `offline-sync` comes across, including the card and comment copies (decision 13), the dropped tag (#36) and the discarded changes after lost rights (#48).

**Architecture:**
- Board rows carry the same `SyncMeta` as lists and tasks. Their `origin` is the raw Deck JSON, and for cards the PUT body as read.
- A `BoardsBackend` adapter part (`src/data/backends/nextcloud/boards.ts`, over the existing `DeckApi` in `src/data/deck/`) does I/O only. It also tells a missing item from a forbidden one by re-listing.
- Two engine steps, `boards` and `cards`, run after `lists` and `tasks` when the adapter has a boards part.
  - The `boards` step (`src/data/engine/boards.ts`) handles the listing, board creates, fields, archive/delete, gone and #48.
  - The `cards` step (`src/data/engine/columns.ts`, `labels.ts`, `cards.ts`, `comments.ts`) reads changed boards and reconciles their columns, tags and cards three ways, then pushes in dependency order.
- Deck has no conditional writes, so a dirty row is always read fresh right before its write and merged (base, local, fresh). A write that landed but lost its answer is harmless: the next run reads it back as already done. Creates use decision 8's stamp and adoption. Comment posts are never resent on their own.
- No UI in this part, except the store's done-column prediction, which already exists. The Sync Issues sheet and sign-in are part 5.

**Tech Stack:** TypeScript, Jest. The existing `src/data/deck` client (`DeckApi`, `createDeckClient`), the memory Deck server (`src/data/deck/memoryServer.ts`), `src/data/deck/merge.ts`, `src/model`.

**Spec:** `docs/superpowers/specs/2026-12-25-local-first-design.md`. It covers phase 4 ("Deck boards, columns, cards, labels and comments in the engine and both adapters") and the part 4 lines of both "Carried into later parts" sections. Behaviour to port is catalogued from `offline-sync` at `0e3ee9c` in `.superpowers/catalogues/old-deck-sync.md` (git-ignored; regenerate from `0e3ee9c` if missing) (cited as **Cat §n**). Old files are read with `git show 0e3ee9c:<path>`; the test names cited come from there. The rules as decided are in `git show 0e3ee9c:docs/conflicts.md` (#32–#50, decisions 8, 10–13). Part 3b brought the reminder half of them into this branch's `docs/conflicts.md`.

## Global Constraints

- Expo SDK 58 in Expo Go, iOS 26+, no custom native code, no new dependencies.
- `src/model` and `src/data` have no UI or platform imports. The engine and adapters must run in Node (`scripts/`).
- TDD for `src/model` and `src/data`: write the failing test first.
- Every task ends with `npx jest`, `npx tsc --noEmit` and `npx expo lint` passing.
- Tests never touch a real server: they run on `MemoryDeckServer` (`src/data/deck/memoryServer.ts`) through the demo boards part. Only `scripts/` writes to the real server, only through `scripts/lib/deckScope.ts`, and only to boards named "Spike Test…". Never sign the app in to the real server.
- No secrets, task or card text, URLs or raw server messages in logs; log lines carry `errorCategory` only. Never update `README.md`.
- **Store before send:** a request goes out only after what describes it is stored (`ctx.stored()`), including a create's `sent` stamp and a comment's `sent` stamp.
- **Read before write:** every card, column, tag and board update reads the item fresh in the same run. It merges base, local and fresh, and writes only fields that differ from the fresh read. The card PUT is the full body built from that read (`DeckApi.readCard` + `updateCard`), so owner, start date, type and order survive. Nothing is written when the cloud already has the result.
- **Decision 8, exactly:** card, column and board creates are stamped `sent: { at, known }`, where `known` is the server ids the container had in the stored state, and the stamp is stored before the POST. A stamped create first re-lists the container. It adopts the first item that is not in `known`, not already some other row's remote, has the same title (boards also the same colour, `sameColor`), and has `lastModified >= at − 900 s` (or none). Tags adopt by `tagKey` (#45) instead.
- **Comments:** a new comment is stamped before its POST. A POST that fails for any reason except sign-in, or a stamp found at launch, makes the comment **refused**. The messages are `This comment may already be posted.` (plus ` A matching comment appeared.` when, after an offline failure, a re-list shows an unseen own comment with the same text), and `Couldn't add a comment. This comment may already be posted. Sending it was interrupted.` for a stamp found at launch. Such a comment is never resent on its own; only Try Again resends.
- **Decision 10:**
  - offline and auth end the pass and count nothing;
  - transient (5xx other than Deck's readable 500s, 408, 429, non-HTTP errors) counts an attempt, and the fifth refuses;
  - Deck's readable 500s and any other 4xx refuse at once;
  - 403/404 go through the existence checks.
  - `MAX_ATTEMPTS = 5` (`src/data/engine/types.ts`).
- **Option ids and labels, exactly** (first = mine). Each kind:
  - `fields`: Mine/Cloud.
  - Card archived in the cloud (#39), `editedDeleted`: `unarchive` "Unarchive and Apply", `keepArchived` "Keep Archived".
  - Card deleted in the cloud (#40), `editedDeleted`: `restore` "Restore with My Edits", `accept` "Accept Deletion".
  - Card deleted here, changed in the cloud (#40), `deletedEdited`: `delete` "Delete Anyway", `keep` "Keep Cloud Version".
  - Card into a column the cloud deleted (#41), `containerGone`: `recreate` "Recreate Column", `discard` "Discard".
  - Column or tag renamed here, deleted in the cloud, `editedDeleted`: `recreate` "Recreate Column" / "Recreate Tag", `accept` "Accept Deletion".
  - Column deleted here, cards added or moved into it in the cloud (#44), `containerDeleteChanged`: `delete` "Delete Anyway", `keep` "Keep Column".
  - Board deleted or archived in the cloud with pending work (#47), `containerGone`: `device` "Keep on This iPhone", `discard` "Discard".
  - Board archived or deleted here, cards added in the cloud (#47), `containerDeleteChanged`: `delete` "Archive Anyway" or "Delete Anyway", `keep` "Keep Board".
  - Card moved to different columns (#37), `moveClash`: `mine` "Move to <my column>", `cloud` "Keep in <cloud column>".
  - Own comment edited here, deleted elsewhere (#49), `editedDeleted`: `post` "Post as New Comment", `discard` "Discard".
  - Comment on a card deleted in the cloud (#50), `containerGone`: `discard` "Discard".
  - Refused board create or a refused change, `readOnly`: `device` "Keep on This iPhone" (board create only), `retry` "Try Again", `discard` "Discard".
- **Decision 13 for cards and comments, exactly:**
  - A complex card clash (`needsCopy`) leaves the original with the cloud's values for the clashing fields; the rest still merge.
  - My version becomes a new local card titled `copyTitle(title)` at the end of the column the card is in locally (a local move counts), carrying my description, due, done and tags.
  - Notice: `"<title or 'A card'>" changed here and in the cloud in ways that can’t be merged. Yours is now "<copy title>".`
  - A clashing comment edit restores the cloud's text on the original and adds my text as a new local comment, with notice `Your edit of a comment was also changed elsewhere, so it was posted as a new comment.`
  - The copy and the original's rewrite are one transaction.
  - Lists, columns, boards and tags are never copied.
- **#48:** when the listing shows a board without edit rights (`canEdit` false), the engine discards that board's unsent card changes. They roll back to base, unsent creates go, and tombstones are restored. It also discards the board's unsent comment adds, edits and deletes (the drafts table stays). Without manage rights (`canManage` false), it discards column, tag and board changes but keeps card edits and comments. No conflict is recorded. A refused board create stays a `readOnly` conflict.
- **Done column:** completing never moves a card, and moving never sends `done`. After a move, the server's `done` wins when both sides are done (the merge rule).
- Conflicts are recorded before the hold (`ctx.hold`). Conflict ids: `conflictId(owner, key, kind)`, with owner `{ kind: 'board', id: <local board id> }` for a board's contents and `{ kind: 'boards' }` for board-level conflicts.
- Commits follow the repo style and end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Explicit pathspecs; never push.

## Review Focus

1. **A card POST lands but its answer is lost; the app restarts.** The next pass adopts it through the stamp: one card, its tags and done applied once. (Task 4: `adopts a lost card create across a restart`.)
2. **An edit made while the card's PUT is out** (between the read and the write) is neither lost nor reverted; it goes out next pass. (Task 4: `an edit made during the PUT is sent next pass`.)
3. **The same card edited here and in the cloud.** A single due-date clash holds a `fields` conflict and stays editable. A description clash makes "… (copy)" once, with the notice, and never twice across a restart. (Task 4: `a description clash keeps both, once across a restart`.)
4. **A board shared read-only after offline edits.** The edits roll back by themselves with no conflict, and the composer draft stays. A board deleted in the cloud with pending work offers **Keep on This iPhone**, which keeps every local change as a device board. (Task 2: `lost edit rights roll back the board's changes`; `a board gone with pending work is kept on the device`.)
5. **A comment whose POST fails after it may have landed** is refused with the warning and never posted twice. Try Again posts it once. (Task 6: `a lost comment POST is refused, never resent; Try Again posts once`.)

---

## File map

| File | Responsibility | Task |
| --- | --- | --- |
| `src/data/backends/types.ts`, `outcome.ts` | `BoardsBackend` interface, Deck outcomes | 1 |
| `src/data/backends/nextcloud/boards.ts`, `index.ts` | Nextcloud boards part over `DeckApi` | 1 |
| `src/data/backends/demo.ts` | Demo boards part over `MemoryDeckServer` | 1 |
| `src/data/engine/engine.ts`, `types.ts` | `boards` and `cards` steps; board resolvers; `notice` keyed by container | 2–6 |
| `src/data/engine/boards.ts` | Listing, board creates, fields, archive/delete, gone, #48 | 2 |
| `src/data/engine/columns.ts`, `labels.ts` | Columns and tags: reconcile, create, rename, reorder, delete, #44–#46 | 3 |
| `src/data/engine/cards.ts` | Cards: reconcile, create, update, tags (#36), archive, delete, #39–#41, copies | 4, 5 |
| `src/data/engine/comments.ts` | Comment reads, adds, edits, deletes, #49, #50 | 6 |
| `src/data/engine/boardHolds.ts` | Board-content conflicts and resolutions | 3–6 |
| `src/data/engine/__tests__/harness.ts` | Harness gains the memory Deck server | 2 |
| `src/data/workspace.ts`, `src/data/store/boards.ts` | New boards' location, watched cards, notices, carried part 4 items | 7 |
| `scripts/deck-integration.ts` (or a new `scripts/boards-integration.ts`), `package.json` | Live check through engine and adapter on "Spike Test" boards | 8 |
| `docs/conflicts.md`, `docs/architecture.md`, `docs/live-scripts.md`, spec | Deck rows and decisions as decided, adapted to local-first | 8 |

Tasks run in order.

---

### Task 1: The boards adapter part

**Files:**
- Modify: `src/data/backends/types.ts`, `src/data/backends/outcome.ts`, `src/data/backends/nextcloud/index.ts`, `src/data/backends/demo.ts`
- Create: `src/data/backends/nextcloud/boards.ts`
- Test: `src/data/backends/__tests__/boards.test.ts` (over `MemoryDeckServer`), `outcome.test.ts`

**Interfaces:**
- Produces:

```ts
interface BoardRef { id: number }
interface RemoteBoard { ref: BoardRef; fields: { title: string; color: string }; archived: boolean; canEdit: boolean; canManage: boolean; token?: string /* lastModified */; origin: unknown }
interface RemoteColumn { id: number; boardId: number; title: string; order: number; isDoneColumn?: boolean; lastModified?: number; origin: unknown }
interface RemoteLabel { id: number; boardId: number; title: string; color: string }
interface RemoteCard { ref: CardRef; card: CardFields & { order: number; archived: boolean; labelIds: number[]; commentsCount?: number }; lastModified?: number; origin: unknown }
interface RemoteComment { id: number; cardId: number; message: string; author: string; createdAt: string; mine: boolean }
interface BoardContents { columns: RemoteColumn[]; cards: RemoteCard[]; labels: RemoteLabel[] }

interface BoardsBackend {
  readonly supports: { comments: boolean; labels: boolean; doneColumns: boolean };
  listContainers(): Promise<RemoteBoard[]>;                 // archived and deleted boards are not listed
  readContents(board: BoardRef): Promise<BoardContents | 'gone'>; // 'gone': deleted, archived or unshared
  readCard(card: CardRef): Promise<{ card: RemoteCard; read: CardRead } | 'gone' | 'archived'>; // re-lists on 403/404
  createBoard / updateBoard(ref, patch, current?) / archiveBoard / removeBoard(...): Promise<WriteResult<…>>;
  createColumn / updateColumn / removeColumn(...): Promise<WriteResult<…>>;
  createLabel / updateLabel / removeLabel(...): Promise<WriteResult<…>>;
  createCard(board, columnId, input: { title; order; description?; due? }): Promise<WriteResult<RemoteCard>>;
  updateCard(read: CardRead, fields: CardWriteFields): Promise<WriteResult<RemoteCard>>;
  setLabels(card: CardRef, add: number[], remove: number[]): Promise<WriteResult<{ dropped: number[] }>>; // #36: a tag gone from the board is dropped
  moveCard(card: CardRef, target: { columnId: number; index: number }): Promise<WriteResult<void>>;
  setArchived(card: CardRef, archived: boolean): Promise<WriteResult<void>>;
  removeCard(card: CardRef): Promise<WriteResult<void>>;
  listComments?(card: CardRef): Promise<RemoteComment[]>;
  createComment? / updateComment? / removeComment?(...): Promise<WriteResult<…>>;
}
```

- `BackendAdapter.boards` uses it (replacing the part 3 placeholder).
- `outcomeOf` maps a `DeckRefusal` (Deck's readable 500) to `refused`, keeping its fixed message.
- `createNextcloudAdapter` gains a `boards` part when the Deck transport is available. `createDemoAdapter(servers: { lists; todos; deck?: MemoryDeckServer })` gains one when `deck` is given.
- Existence (Cat §1.6):
  - A card GET 403/404 re-lists its board's stacks: still listed means it is read at its listed stack, absent means `'gone'`.
  - A stacks 403/404 checks the board: gone or archived means `'gone'`.
  - A tag delete 403/404 on a board that lacks the tag is `ok`.
  - A comment delete 403/404 re-lists the comments: still listed means `refused`, else `ok`.

- [ ] **Step 1: Write the failing tests** (over `MemoryDeckServer`):
  - `lists active boards with rights and lastModified as token`;
  - `readContents of a deleted or archived board is gone`;
  - `readCard finds a card at its listed stack after a stale route (Cat §1.6)`;
  - `updateCard sends the full body as read: a start date set elsewhere survives`;
  - `setLabels drops a tag the cloud deleted and assigns the rest (#36)`;
  - `a readable Deck 500 is refused with its fixed message`;
  - `a boards-only demo adapter has no lists part`.
- [ ] **Step 2: Run them and see them fail.** Run `npx jest src/data/backends`.
- [ ] **Step 3: Implement.** Reuse `DeckApi` (`src/data/deck/types.ts`) for every call. The adapter maps errors with `outcomeOf` and never merges.
- [ ] **Step 4: Run all checks.**
- [ ] **Step 5: Commit.** Subject: "Add the Deck boards part to the backend adapters".

### Task 2: Boards in the engine: listing, creates, fields, archive and delete, gone, lost rights

Port Cat §2.1, §2.3 (full vs incremental: the store already holds every board's contents, so a full pass reads every board whose token changed), §3.1 (boards), §3.5 and §4.9.

**Files:**
- Create: `src/data/engine/boards.ts`
- Modify:
  - `src/data/engine/engine.ts`: steps `boards` and `cards` when `adapter.boards`; `HELD_TABLES` gains `boards`, `columns`, `cards`, `labels`, `comments`;
  - `src/data/engine/types.ts`: `BoardSync`, `Pass.boards`; `notice(containerId, message)` covers boards;
  - `src/data/engine/__tests__/harness.ts`: `MemoryDeckServer` and `h.deck`.
- Test: `src/data/engine/__tests__/boards.test.ts`

**Interfaces:**
- `BoardSync extends SyncMeta { remote?: { id: number; token?: string; contentToken?: string }; base?: { title: string; color: string } }`.
- The listing:
  - A board new to this device becomes a row (`archived` false) with `canEdit`/`canManage` from the listing.
  - A listed board's rights update its row as server data, never as an edit.
  - A board missing from the listing (deleted, archived or unshared):
    - clean: purged with its contents (`onBoardRemoved`);
    - with pending work: `containerGone` (`device`, `discard`).
- Creates: stamped (decision 8) over a listing taken in this pass, then adopted or POSTed.
- Fields: `mergeNamed` against the fresh board, then PUT only changed fields. Both sides changed → `fields`.
- Archive and delete here: cards in the cloud's board that the device never had, without `force` → `containerDeleteChanged`.
- #48 discard as in Global Constraints, run on the listing before anything of that board is sent.
- Keep on This iPhone drops the board's and its rows' sync (as lists' `keepOnDevice`).

- [ ] **Step 1: Write the failing tests:**
  - `pulls the listed boards into the store`;
  - `a board created here is created once; a lost POST is adopted by its stamp`;
  - `a board renamed on both sides is a fields conflict`;
  - `lost edit rights roll back the board's changes, comments included, and keep the draft`;
  - `lost manage rights roll back column changes but send card edits`;
  - `a board gone with pending work is kept on the device`;
  - `archiving here while the cloud added a card asks first`;
  - `a clean board gone in the cloud leaves the device`.
- [ ] **Step 2: Run them and see them fail.** Run `npx jest src/data/engine/__tests__/boards.test.ts`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run all checks.**
- [ ] **Step 5: Commit.** Subject: "Sync boards through the engine".

### Task 3: Columns and tags

Port Cat §3.3, §3.4 (not "tag edits everywhere": that's Task 7), §4.1 `mergeNamed`, §4.8, and the "renamed here, deleted in the cloud" conflicts (Cat open question 3, now catalogued).

**Files:**
- Create: `src/data/engine/columns.ts`, `src/data/engine/labels.ts`, `src/data/engine/boardHolds.ts`
- Modify: `src/data/engine/engine.ts` (the `cards` step reads a board whose token changed, or that has dirty rows, and reconciles columns and tags before cards)
- Test: `src/data/engine/__tests__/columns.test.ts`, `labels.test.ts`

**Interfaces:**
- Column rows: `remote { id }`, base `{ title, order }`.
  - A stamped create is adopted.
  - Renames merge as scalar 'Name'.
  - Reorder never conflicts: only changed orders are written, dense 0..n−1 among the cloud's columns (#43).
  - Delete with cards added or moved in by the cloud → `containerDeleteChanged` (#44). A delete that lands purges the column's card rows: Deck cascades.
- Label rows: `remote { id }`, base `{ title, color }`.
  - A create adopts an existing tag with the same `tagKey`, with no POST (#45).
  - A rename onto another tag's key merges into it: assign the target to the listed cards carrying the source, then delete the source.
  - Both name and colour changed → `fields` (#46).
- Renamed here and deleted in the cloud (column or tag) → `editedDeleted` `recreate`/`accept`.
- Resolutions live in `boardHolds.ts`, registered as the `board:<id>` resolver.

- [ ] **Step 1: Write the failing tests:**
  - `a column created here is adopted after a lost POST`;
  - `column order merges without asking (#43)`;
  - `a column renamed on both sides is a fields conflict`;
  - `a column renamed here and deleted in the cloud: Recreate Column makes it again`;
  - `deleting a column the cloud added a card to asks (#44); Delete Anyway deletes it`;
  - `a tag created here with a name the cloud has is adopted, no POST (#45)`;
  - `a tag renamed here to an existing name merges into it`;
  - `a tag's name and colour changed on both sides is a fields conflict (#46)`.
- [ ] **Step 2: Run them and see them fail.** Run `npx jest src/data/engine/__tests__/columns.test.ts src/data/engine/__tests__/labels.test.ts`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run all checks.**
- [ ] **Step 5: Commit.** Subject: "Sync columns and tags through the engine".

### Task 4: Cards: reconcile, create, update, tags, archive, delete, copies

Port Cat §3.2 (all but moves), §4.1, §4.2, §4.5 (cards), §4.6 (#39, #40), §4.7 (#36) and §1.3–§1.5.

**Files:**
- Create: `src/data/engine/cards.ts`
- Modify: `src/data/engine/boardHolds.ts`, `src/data/engine/engine.ts`
- Test: `src/data/engine/__tests__/cards.test.ts`

**Interfaces:**
- Card rows:
  - `remote { id, column: <remote stack id>, lastModified? }`;
  - base: the card fields as last synced (title, description, due, done, labelIds as local ids, columnId, order, archived);
  - `origin`: the PUT body as read.
- Pull, for a clean row: the cloud becomes base and data. A due compares with `deckDueInfo` equality (Cat open question 7).
- Push, for a dirty row:
  - `readCard`; `'gone'` → #40, `'archived'` → #39;
  - `mergeCard(base, local, fresh)`:
    - no conflicts: set labels, then one full PUT if title, description, due or done differ from the read;
    - one scalar conflict: hold `fields`;
    - `needsCopy`: the copy, as in Global Constraints.
- Creates are stamped (decision 8): POST at the end of the column (`nextOrder` of the cloud's column). Done and tags follow as an update in the same run.
- Archive: `setArchived` when local `archived` differs from fresh.
- Delete: read; gone → done; shown fields changed in the cloud and not `force` → `deletedEdited`; else DELETE.
- A held card holds a later delete of its column, of a tag it carries, and of its board (decision 12 as dependencies).
- `restore` (#40) creates a new card with my version in its column, else the first column. With no column: `'The board has no column to restore the card in.'`.

- [ ] **Step 1: Write the failing tests:**
  - `pulls cards and keeps a clean card equal to the cloud`;
  - `an edit is sent with one full PUT and nothing when the cloud already has it`;
  - `adopts a lost card create across a restart`;
  - `an edit made during the PUT is sent next pass`;
  - `a due date changed on both sides is a fields conflict and stays editable`;
  - `a description clash keeps both, once across a restart`;
  - `two clashing fields make a copy with my done and tags`;
  - `a tag deleted in the cloud is dropped from the edit, the rest goes out (#36)`;
  - `an edit of a card archived in the cloud: Unarchive and Apply`;
  - `an edit of a card deleted in the cloud: Restore with My Edits makes a new card`;
  - `deleting a card the cloud changed asks; deleting one the cloud only moved does not`;
  - `a 500 "This board is archived." refuses the change at once`;
  - `a 503 counts an attempt; the fifth refuses`.
- [ ] **Step 2: Run them and see them fail.** Run `npx jest src/data/engine/__tests__/cards.test.ts`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run all checks.**
- [ ] **Step 5: Commit.** Subject: "Sync cards through the engine, keeping both versions of a complex clash".

### Task 5: Card moves, order and the done column

Port Cat §3.2 "Move", §1.5, #37, #38 and #41.

**Files:**
- Modify: `src/data/engine/cards.ts`, `src/data/engine/boardHolds.ts`
- Test: `src/data/engine/__tests__/cardMoves.test.ts`

**Interfaces:**
- A card whose local `columnId` or `order` differs from base is moving.
  - The target column has no remote: the card waits for the column's create.
  - The target column is gone in the cloud: `containerGone` (`recreate` "Recreate Column", `discard`).
  - The card's cloud column is neither base nor target: `moveClash`.
  - Otherwise the index is computed in the target as the cloud has it (local order wins). The card is already there: no request. Else `moveCard`, then re-read the target's cards, since Deck renumbers them.
- A move and a field edit in one row: move first, then the update over a fresh read.
- The done column: the server's `done` after the move merges by the done rule (both done keeps the cloud's timestamp). Moving never sends `done`.
- Decision 13 copies go to the column the card is in locally (Task 4). A copy whose column the cloud deleted meets #41.

- [ ] **Step 1: Write the failing tests:**
  - `moves a card to another column at an index`;
  - `local order wins among the cloud's order (#38)`;
  - `moved to different columns on each side: Move to / Keep in (#37)`;
  - `a move into a column the cloud deleted asks (#41); Recreate Column makes it and moves the card`;
  - `a move into the done column takes the server's done time`;
  - `a card moved into a column created here waits for the column`.
- [ ] **Step 2: Run them and see them fail.** Run `npx jest src/data/engine/__tests__/cardMoves.test.ts`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run all checks.**
- [ ] **Step 5: Commit.** Subject: "Move cards between columns through the engine".

### Task 6: Comments

Port Cat §2.5, §3.6, §4.5 (comments), #49 and #50. Comments are read for cards whose `commentsCount` changed in a board read, and for watched cards (`Workspace.watchComments`, Task 7; the engine takes `Pass.watched: Set<localCardId>`). Comments don't move a board's `lastModified` (Cat open question 10), so watched cards are read every pass.

**Files:**
- Create: `src/data/engine/comments.ts`
- Modify: `src/data/engine/boardHolds.ts`, `src/data/engine/engine.ts`
- Test: `src/data/engine/__tests__/comments.test.ts`

**Interfaces:**
- Comment rows: `remote { id }`, base `{ message }`, `mine` from the server.
- A new local comment (no remote) is stamped, then POSTed once. Its outcome follows Global Constraints; a stamp found at launch is refused.
- Edits of own comments merge by words. A clash restores the cloud's text and adds mine as a new comment (decision 13). Edited here and deleted elsewhere → #49.
- Deletes: 403/404 and not listed → done; still listed → refused.
- A comment on a card gone in the cloud, or on a card whose create was discarded → #50.
- Comments wait for their card's create, never for its holds.

- [ ] **Step 1: Write the failing tests:**
  - `reads comments of a card whose count changed and of watched cards`;
  - `a comment added offline is posted once online`;
  - `a lost comment POST is refused, never resent; Try Again posts once`;
  - `a stamp found at launch refuses the comment with the interrupted text`;
  - `an edit clash keeps the cloud's comment and posts mine as new`;
  - `edited here, deleted elsewhere: Post as New Comment (#49)`;
  - `a comment on a card deleted in the cloud: Discard (#50)`;
  - `a comment on a held card is sent`.
- [ ] **Step 2: Run them and see them fail.** Run `npx jest src/data/engine/__tests__/comments.test.ts`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run all checks.**
- [ ] **Step 5: Commit.** Subject: "Sync comments through the engine".

### Task 7: Workspace: boards on the connected backend, watched cards, tag edits, carried items

**Files:**
- Modify: `src/data/workspace.ts`, `src/data/store/boards.ts`, `src/data/__tests__/workspace.test.ts`, `src/data/store/__tests__/boards.test.ts` (or the existing board store tests)
- Modify (carried part 1–2 items, spec "Carried … part 1–2", Part 4 line): `editTag` with two labels sharing a `tagKey`; `setCommentDraft` on read-only boards; BoardSettings in Home has no alert; the launch parent check for comments whose card is missing. Find each with `git log -S` or `grep`; fix with a test.
- Modify (carried part 3 minors, spec "Carried … part 3", Part 4 line): a reminted copy whose source list was deleted here is checked; a transient 5xx keeps the candidate; `Pass.edit` is used or removed; double blank lines in `engine.ts` and `holds.ts`.

**Interfaces:**
- `Workspace.createBoard` puts a new board on the connected backend when it has a boards part (`sync: { backend }`), else on the device.
- `Workspace.watchComments(cardId): () => void` keeps a card's comments read every pass while watched.
- Board notices reach `boardSession(id).note(message)`.
- A board removed by sync forgets its LocalMeta.
- Renaming or deleting a tag everywhere (Home) edits the label rows of every board that shows the tag and that the user can manage. With a row engine that's ordinary local edits, so no pending-edit record is needed: the store already has every board's tags after a full pass (decision 11).
- A boards-only adapter never touches lists, and a lists-only one never touches boards.

- [ ] **Step 1: Write the failing tests:**
  - `connect pulls the demo boards into the store`;
  - `a new board goes to the connected boards backend; with a lists-only adapter it stays on the device`;
  - `watched cards' comments are read every pass`;
  - `a board notice reaches its session`;
  - `renaming a tag everywhere skips boards without manage rights`;
  - plus one test per carried item.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run all checks.**
- [ ] **Step 5: Commit.** Subject: "Let the workspace sync boards and tidy the carried items".

### Task 8: Live script and docs

**Files:**
- Create or modify: `scripts/boards-integration.ts` and a `package.json` entry `nc:boards` (tsx), like `nc:lists`.
- Modify: `docs/live-scripts.md`, `docs/architecture.md`, `docs/conflicts.md`, `docs/nextcloud-api.md` (recovery policy, Deck), and the spec (strike the part 4 lines this plan did).

**Interfaces:**
- Consumes: `createNextcloudAdapter` with a boards part whose Deck transport is wrapped by `scripts/lib/deckScope.ts`, so only "Spike Test…" boards are written, plus the board filter. `Workspace` runs over `MemorySyncStore`.

- [ ] **Step 1: Write the script.** It reads credentials as the other `nc:*` scripts do and prints only step names and pass/fail. Steps:
  1. Connect; only "Spike Test…" boards are pulled.
  2. Create the board "Spike Test <timestamp>" with two columns and a tag; sync; assert them on the server.
  3. Add a card with a due date and the tag; sync; assert.
  4. Rename the card locally while another client edits its description; sync; assert both and no conflict.
  5. Edit the same description on both sides; sync; assert a "… (copy)" card and the notice.
  6. Move the card to the other column; sync; assert.
  7. Add a comment; sync; assert it posted once.
  8. Delete the board; sync; assert it's gone (`finally` deletes it if a step failed).
- [ ] **Step 2: Run it.** The owner has given standing permission. Run `scripts/leak-check.sh` first.
- [ ] **Step 3: Update the docs.**
  - `conflicts.md`:
    - #32, #36, #48, #49 as at `0e3ee9c`, and decision 13's "Cards" and "Comments";
    - #47 gains Keep on This iPhone;
    - the column and tag "renamed here, deleted in the cloud" rows;
    - decision 11 rewritten for the store (every board's contents are in the store after a full pass).
  - `architecture.md`: the boards step.
  - `live-scripts.md`: `nc:boards`.
  - `nextcloud-api.md` D, Deck: read before write, no queue.
- [ ] **Step 4: Run all checks.**
- [ ] **Step 5: Commit.** Subject: "Check board sync against the real server and note it in the docs".
