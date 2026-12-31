# Nextcloud API facts for the Forgor data layer (Deck REST/OCS, CalDAV, Tasks web app)

Developer reference for `src/data/`. Examples use `https://cloud.example.com` and placeholder identifiers. Part E records guarded write tests (R4). Part F covers sign-in. [Architecture](architecture.md#architecture-and-data-flow) describes how the app uses these facts.

## 0. Versions and how each fact was established

**How Forgor uses this** — Check version-specific behaviour against these revisions before changing a request.

Reference versions from capabilities:
Nextcloud **35.0.3**, Deck **1.19.3** (API versions `1.0` and `1.1`), Tasks web app **0.18.1**.

| Tag in this document | Meaning |
|---|---|
| **[live]** | Verified with a read-only request (GET / PROPFIND / REPORT) against the reference server. |
| **[src]** | Read from source code at the commit named below. Not executed. |
| **[docs]** | From the published documentation (URL given). |
| **[infer]** | Deduced from source, never observed. Verify with a throwaway write test before relying on it. |

Source commits used (all on GitHub):

| Repo | Ref | Commit |
|---|---|---|
| [nextcloud/deck](https://github.com/nextcloud/deck/tree/fdbbce88a1b2) | tag `v1.19.3` | `fdbbce88a1b2` |
| [nextcloud/deck](https://github.com/nextcloud/deck/tree/a8dda64f3a86) | `main` (Deck 2.0.0-dev, NC 36), for drift checks only | `a8dda64f3a86` |
| [nextcloud/server](https://github.com/nextcloud/server/tree/7764ef4927e5) | tag `v35.0.3` (apps/dav, lib/private/AppFramework) | `7764ef4927e5` |
| [sabre-io/dav](https://github.com/sabre-io/dav/tree/ba7f020fd831) | `master` (what NC bundles) | `ba7f020fd831` |
| [nextcloud/tasks](https://github.com/nextcloud/tasks/tree/0326c958b3cb) | tag `v0.18.1` (identical to `main` `73886db91cca` for `src/store/tasks.js`, `src/store/calendars.js`, `src/models/task.js`) | `0326c958b3cb` |
| [nextcloud/cdav-library](https://github.com/nextcloud/cdav-library/tree/25b54bb90895) | tag `v2.6.2` (the DAV client the Tasks web app uses) | `25b54bb90895` |
| [nextcloud/text](https://github.com/nextcloud/text/tree/9ea44a063bda) | tag `v35.0.4` | `9ea44a063bda` |

Deck docs: <https://deck.readthedocs.io/en/latest/API/> (file `docs/API.md`). The docs lag the code
in several places; this document says so wherever it matters.

**Drift warning.** Deck `main` already differs from `v1.19.3` (e.g. card `PUT` leaves an omitted
`description` unchanged on `main`, but wipes it on 1.19.3; see A.4.3). The client must work on the
oldest server it supports. Rule of thumb used below: when the two differ, document the 1.19.3
behaviour and write requests that are correct under both.

---

## Part A. Deck

**How Forgor uses this** — Use REST for board data and OCS for comments and moves.

### A.0 Common rules for every Deck call

**How Forgor uses this** — Send JSON explicitly and report safe status messages.

Base URLs:

- REST: `https://cloud.example.com/index.php/apps/deck/api/v1.0` (v1.1 is identical except for the attachments
  endpoints, which Forgor does not use; `GET /api/v1.1/boards` returned 200 **[live]**). Use `v1.0`.
- OCS: `https://cloud.example.com/ocs/v2.php/apps/deck/api/v1.0` (responses wrapped as
  `{"ocs":{"meta":{"status","statuscode","message"},"data":...}}`).

Headers on every request **[docs, live]**:

```
Authorization: Basic base64(loginName:appPassword)
OCS-APIRequest: true
Accept: application/json            (ask for JSON explicitly: OCS answers XML when asked, [live])
Content-Type: application/json      (on every request with a body)
```

`Content-Type: application/json` is required for bodies. Nextcloud only parses a JSON body for JSON
content types; a body JSON key then **overrides a URL parameter of the same name**
(`lib/private/AppFramework/Http/Request.php@7764ef4`, `decodeContent()` merges body after URL params
**[src]**). **Contradicted live (R4) for the REST card `reorder`: a body `stackId` is ignored and the
URL `{stackId}` decides the target stack (E.4).** Do not rely on body-overrides-URL anywhere; put the
value you mean in the URL.

Date format: ISO 8601 with offset. The 1.19.3 validator
(`lib/Validators/BaseValidator.php` `datetime()`) accepts `YYYY-MM-DDTHH:MM[:SS[.fff]]` followed by
`Z` or `±HH:MM`, plus `Y-m-d`, `Y-m-d H:i:s` **[src]**. Responses are always `YYYY-MM-DDTHH:MM:SS+00:00`
(`DateTime::format('c')`, observed offset `+00:00`) **[live]**.
**Always send UTC** (`2026-03-01T09:00:00+00:00`): **verified (R4)**: a non-UTC offset is NOT
converted, the wall-clock digits are stored and read back with `+00:00` (`10:00:00+01:00` reads back
`10:00:00+00:00`, one hour wrong). `Z`, `+00:00`, `.000Z` and a bare date all work (E.5). The Deck web UI sends UTC.

Error shape (REST): `{"status": <int>, "message": "<text>"}` **[docs, live]**.
Status mapping (`lib/Middleware/ExceptionMiddleware.php@fdbbce8`) **[src]**:

| HTTP | When |
|---|---|
| 400 | `BadRequestException`: validation (title empty/too long, `title must be unique` for labels, bad date). |
| 403 | No permission **and also any id that does not exist** (`DoesNotExistException` is mapped to `403 Permission denied` so ids do not leak; a missing board gave `403` **[live]**). |
| 404 | Only for explicit `NotFoundException` (e.g. a comment id that does not exist). |
| 409 | `ConflictException` (not used by the endpoints below). |
| **500** | The base `StatusException`, e.g. **"Operation not allowed. This board is archived."** and "This card is archived." and "Label does not exist". These are real 500 responses with a readable `message`; do not treat 500 as "server broken". |

Permissions (board ACL; the owner has all): READ < EDIT < MANAGE. **Cards** need EDIT. **Stacks,
labels, board update/delete** need MANAGE. **Creating a comment needs only READ.** Read the
`permissions` object on the board (`PERMISSION_READ|EDIT|MANAGE|SHARE`, **[live]**) to hide actions.

Soft deletes: boards, stacks and cards are never removed by the API. `DELETE` sets `deletedAt`;
Deck's hourly cron job (`lib/Cron/DeleteCron.php`) purges boards and cards older than
`trashRetentionHours` (default `5` in `ConfigService::getTrashRetention`, an admin setting) **[src]**.
Consequence for scripts: a throwaway "Spike Test" board cannot be hard-deleted through the API; it
stays as `deletedAt > 0` until the cron runs.

### A.1 Boards

**How Forgor uses this** — Request details so label definitions arrive with active boards.

| Op | Request | Notes |
|---|---|---|
| List | `GET /boards` (`?details=true` adds labels, stacks metadata, users) | 200 array. Returns an `ETag` header and honours `If-None-Match` (304) and `If-Modified-Since` **[live]**. |
| Get | `GET /boards/{boardId}` | `ETag` header **[docs]**. The board with its `labels`, also archived; a deleted board comes back with `deletedAt` set (the client treats it as gone) **[docs]**. The boards adapter reads this one board for a board's tags and to tell a gone board, column or tag from a forbidden one (an answer without `labels` takes them from `GET /boards?details=true`, logged); `npm run nc:deck-integration` checks the labels **[live, 2026-12-24]**. |
| Create | `POST /boards` body `{"title": "...", "color": "ff0000"}` | 200 board object. Needs the capability `deck.canCreateBoards` (else 403) **[docs]**. |
| Update | `PUT /boards/{boardId}` body `{"title": "...", "color": "ff0000", "archived": false}` | 200 board. MANAGE. |
| Delete | `DELETE /boards/{boardId}` | 200, returns the board with `deletedAt` set (soft). 400 if already deleted. MANAGE. |
| Undo delete | `POST /boards/{boardId}/undo_delete` (no body) | 200, `deletedAt: 0`. MANAGE. (The internal route is `deleteUndo`; the REST one is `undo_delete`.) |

Fields and limits **[src: BoardServiceValidator, BoardService]**:

- `title`: required, not empty, **max 100 chars**.
- `color` requires up to six hex digits without `#` **[live]**. The validator checks only length, so a stray `#` or
  `00ff00ff` is rejected only when longer than 6; normalise to `RRGGBB` yourself.
- `PUT` requires **both `title` and `color`** (typed non-null arguments, no defaults). **`archived`
  defaults to `false`: omitting it un-archives the board.** Always send the full triple, echoing the
  current `archived`.
- `create` seeds **four default labels** (`31CC7C` Finished, `317CCC` To review, `FF7A66` Action
  needed, `F1DB50` Later; titles localised to the server language) and **no stacks**.
- Response fields of a board **[live]**: `id, title, owner{primaryKey,uid,displayname,type}, teamId,
  color, archived, labels[], acl[], permissions{}, users[], shared, stacks[] (only with details),
  activeSessions[], deletedAt, lastModified, shareToken, externalId, settings{notify-due,calendar},
  ETag`.
- The list contains archived and (in principle) soft-deleted boards: filter `archived` and
  `deletedAt > 0` on the client.
- `acl[]` is on every board answer, the single `GET /boards/{boardId}` too, empty when the board isn't
  shared: `id, type, participant, permissionEdit, permissionShare, permissionManage, owner`. `type` is 0 for
  a user, 1 a group, 6 a user of another server, 7 a team; `participant` is an object
  (`primaryKey, uid, displayname, type`), or a plain name when Deck can't resolve it **[src]**. The
  board's owner isn't in it.

### A.2 Board labels

**How Forgor uses this** — Keep board label definitions separate from card assignments. Renaming or deleting a tag
everywhere skips boards whose `permissions.PERMISSION_MANAGE` is `false` (shared without MANAGE):
Deck would refuse every attempt. A board without that flag counts as manageable.

Labels belong to a board (`board.labels[]` has `{id,title,color,boardId,cardId:null,lastModified,ETag}`
**[live]**).

| Op | Request | Body |
|---|---|---|
| Create | `POST /boards/{boardId}/labels` | `{"title":"Finished","color":"31CC7C"}` |
| Update | `PUT /boards/{boardId}/labels/{labelId}` | `{"title":"...","color":"..."}` (both required) |
| Delete | `DELETE /boards/{boardId}/labels/{labelId}` | none; also deletes all card assignments of that label |
| Get | `GET /boards/{boardId}/labels/{labelId}` | |

Rules **[src: LabelService, LabelServiceValidator]**: MANAGE permission; `title` 1..100 chars and
**unique per board** (else 400 `title must be unique`); `color` max 6 chars **and must be valid hex**
(`hex_color`), no `#`; a board that is archived refuses with the 500 "archived" error.

Assign / remove on a card (EDIT permission; the label must belong to the card's board, else 500
`Operation not allowed. Label does not exist.`) **[src]**:

```
PUT /boards/{boardId}/stacks/{stackId}/cards/{cardId}/assignLabel    {"labelId": 37}
PUT /boards/{boardId}/stacks/{stackId}/cards/{cardId}/removeLabel    {"labelId": 37}
```

OCS equivalents: `POST /ocs/v2.php/apps/deck/api/v1.0/cards/{cardId}/label/{labelId}` and
`DELETE` on the same path. Assigning is a plain `INSERT`: **assigning a label that is already assigned
is not guarded. Verified (R4): the second call returns `200` and creates a duplicate row (the card then
lists the label twice); a single `removeLabel` removes both** (E.6). Diff against the card's current `labels`
before calling. Labels can also be supplied at creation: `POST .../cards` accepts `"labels": [id,...]`
**[src: CardApiController::create]**.

A card in a stack list carries `labels: [{id,title,color,boardId,cardId,...}]`.

### A.3 Stacks (columns)

**How Forgor uses this** — Render each stack as a section or page, including empty stacks.

| Op | Request | Body |
|---|---|---|
| List with cards | `GET /boards/{boardId}/stacks` | none. Optional `If-Modified-Since` (see A.6). |
| List with archived cards | `GET /boards/{boardId}/stacks/archived` | none |
| Create | `POST /boards/{boardId}/stacks` | `{"title":"To do","order":0}` (**both required**) |
| Update / rename / reorder | `PUT /boards/{boardId}/stacks/{stackId}` | `{"title":"...","order":2}` (**both required**) |
| Delete | `DELETE /boards/{boardId}/stacks/{stackId}` | none; soft delete (`deletedAt`) |
| Re-sequence (OCS) | `PUT /ocs/v2.php/apps/deck/api/v1.0/stacks/{stackId}/reorder` | `{"order": 1}` |
| Mark as "Done" column (OCS) | `PUT /ocs/v2.php/apps/deck/api/v1.0/stacks/{stackId}/done` | `{"boardId":1,"isDone":true}` (MANAGE; clears the flag on the other stacks and marks every card already in the stack as done). See A.4.4. |

**[src: StackService, StackApiController]**:

- All stack writes need **MANAGE** on the board. Title 1..100 chars, `order` an integer.
- `PUT` also resets `deletedAt` to `0` (it restores a deleted stack). It does not touch cards.
- **Reorder:** the REST `PUT` only writes the `order` you send; it does **not** shift the other
  stacks, so you must send the new order of every affected stack yourself (or use the OCS
  `.../stacks/{id}/reorder`). The OCS endpoint sorts the board's stacks by `order`, puts the moved
  stack at index `order` and **renumbers all others to the consecutive integers `0..n-1`, skipping
  the slot** (same algorithm as card reorder in A.4.5). It returns the stacks.
- The stack list excludes deleted stacks, and (1.19.3) archived and deleted cards
  (`StackMapper::findAll`, `CardMapper::findAllForStacks`). Keep the client-side filter anyway.
- `GET .../stacks/archived` answers the same stacks with only their archived, not deleted cards
  (`StackService::findAllArchived`, 1.19.3 **[src]**, not tried live): labels and `attachmentCount` are set,
  `assignedUsers` and `commentsCount` are not (so Forgor says "with any comments and assigned people"). The active list sets `attachmentCount` (an integer, files of
  every kind) and `assignedUsers` on each card (`enrichCards`). Forgor reads both lists and the board itself (its `acl`) only before a
  board's move to the device (`DeckClient.listLosses`), and treats an answer without them as unknown.
- A stack with no cards has no usable `cards` key (absent/null): use `?? []`.
- Stack fields **[live]**: `id, title, boardId, deletedAt, lastModified, cards[], order, isDoneColumn,
  ETag` (`isDoneColumn` since Deck 1.18 **[src: tags]**). The **stack list has no `ETag` header and
  ignores `If-None-Match`** (verified: 200, header absent), contrary to the docs; the per-stack
  `GET .../stacks/{stackId}` does set it **[src]**.
- Card order values can be negative or sparse **[live]**.
  Always sort by `order` then `id`; never assume `0..n-1`.

### A.4 Cards

**How Forgor uses this** — Serve both board views and the card sheet from one `BoardSession` over the local store.

#### A.4.1 Card object **[live, 1.19.3]**

**How Forgor uses this** — Map the completion timestamp to the circle state.

```
id, title, description (markdown string, "" when empty), color (null), stackId, type ("plain"),
lastModified, lastEditor, createdAt, labels[], assignedUsers[], attachments[], attachmentCount,
owner{primaryKey,uid,displayname,type}, order, archived, done (ISO string | null),
duedate (ISO string | null), startdate (ISO | null; Deck >= 1.18), deletedAt, commentsUnread,
commentsCount, dependentCards[], ETag, overdue, referenceData
```

`done` is a **timestamp**, not a boolean: truthy means done, and the value is the completion time.
`done` exists since Deck **1.12** (the property is absent from the `Card` entity in 1.11.0); its
semantics are in A.4.4.

#### A.4.2 Create

**How Forgor uses this** — Associate the draft with its destination column.

```
POST /boards/{boardId}/stacks/{stackId}/cards
{"title":"Buy milk","type":"plain","order":3,"description":"","duedate":"2026-03-01T09:00:00+00:00"}
```

- `title` required (1..255). `type` default `plain`. **`order` defaults to `999`** (lands last, not
  normalised). `description` default `""`, `duedate`/`startdate` default null, optional `labels:[ids]`,
  `users:[{id,type}]` (assignees, unused), `color`.
- Response 200: the card object (with `id`). EDIT on the stack; refused with 500 on an archived board.
- For "add at the bottom", send `order = (number of cards in the stack)` or `max(order)+1` rather
  than relying on 999, otherwise later reorders see a gap.

#### A.4.3 Update (`PUT`) replaces the card

**How Forgor uses this** — Merge a patch into a fresh GET before writing a complete card.

```
PUT /boards/{boardId}/stacks/{stackId}/cards/{cardId}
{
  "title": "...",              required (1..255)
  "type": "plain",             required
  "owner": "<uid>",            required: send card.owner.uid
  "description": "...",        see below
  "order": 3,                  integer, default 0
  "duedate": "<ISO>" | null,
  "startdate": "<ISO>" | null,
  "archived": false,
  "done": "<ISO>" | null
}
```

Behaviour of **omitted** fields on Deck 1.19.3 (`CardApiController::update` + `CardService::update`,
**[src]**; `main` identical unless stated). **Verified live (R4) for `description`, `order`, `duedate`,
`startdate`, `done` (wiped) and `archived` (kept), see E.3:**

| Field | If omitted |
|---|---|
| `title`, `type`, `owner` | request fails (required). |
| `description` | **1.19.3: overwritten with `""`** (default `''`). On `main` (NC 36): left unchanged (`?string = null`). Always send it. |
| `order` | **set to 0** (default `0`): the card jumps to the top. |
| `duedate` | **cleared to null**. |
| `startdate` | **cleared to null**. The app does not edit it, but the Deck web UI can set it, so **echo the value read from the card**. |
| `done` | **cleared to null (the card becomes not-done)**: `array_key_exists('done', params)` decides; absent key means `setDone(null)`. |
| `archived` | unchanged (`null` is a no-op). |
| `color` | unchanged (only applied when the key is present). |
| `deletedAt` | the REST route passes `0`, so a `PUT` on a soft-deleted card restores it. |

Therefore the **read-modify-write recipe**: `GET` the single card right before writing
(`GET .../cards/{cardId}`, which also returns an `ETag`), apply only the user's change, and send
every field above back. This shrinks, but cannot remove, the lost-update window (A.6).

`PUT` also **moves** a card: a `stackId` in the URL or body (body wins **[src, not tested; the reorder route showed the URL winning, E.4]**) changes `stack_id`, and a
stack of another board moves it across boards, re-mapping labels by title. Do not use `PUT` for
moves; use `reorder` (A.4.5), which also normalises `order`.

Permissions/guards: EDIT; 500 if the board is archived; 500 "This card is archived" when sending
`archived:true` for an already archived card.

#### A.4.4 Done / undone, archive / unarchive, delete

**How Forgor uses this** — Expose completion and archive as distinct actions.

- **Done (documented, supported on 1.19.3):** `PUT` the card (A.4.3) with `"done": "<ISO UTC now>"`.
  **Undone:** same `PUT` with `"done": null`. There is **no REST endpoint named done/undone**
  (`routes.php` has `card#done` / `card#undone` only on the internal web route
  `/index.php/apps/deck/cards/{id}/done|undone`, a CSRF-protected UI route; with `OCS-APIRequest: true`
  the CSRF check is bypassed (`Request::passesCSRFCheck`) so it would work, but it is not a public API
  and is not documented. Do not use it).
- **Done column:** if the board has a stack with `isDoneColumn: true` (Deck >= 1.18), then moving a
  card **into** it via `reorder` sets `done = now` automatically, and moving it **out** of it clears
  `done`. The internal `card#done` route also auto-moves the card into the done column. A REST `PUT`
  with `done` does **not** move anything. Decision for Forgor: complete = `PUT done`, never move
  the card; show `done` as the checkbox state independent of the column. (Open design choice, see
  section D.)
- **Archive:** `PUT .../cards/{cardId}/archive`, **unarchive:** `PUT .../unarchive` (no body, 200
  returns the card). Alternative: `archived: true|false` in the `PUT`. Archived cards disappear from
  the stack list.
- **Delete:** `DELETE .../cards/{cardId}` (no body) soft-deletes (`deletedAt = now`), 200 returns the
  card. There is no undo endpoint other than the `PUT` trick above. Purged by cron (A.0).

#### A.4.5 Reorder within a stack and move to another stack

**How Forgor uses this** — Prefer OCS; on a 404 or 405 fall back to REST with the destination stack in the path (and body). Re-read the board after moves and label changes: reorder responses are incomplete, a done column can change completion, and a repeated label assignment duplicates the label (E.6).

```
PUT /boards/{boardId}/stacks/{stackId}/cards/{cardId}/reorder
{"order": 2, "stackId": 7}
```

**[src: CardApiController::reorder, CardService::reorder/reorderCards @ v1.19.3]**

- `order` (required int): the **index** the card should have in the **target** stack.
- **Verified (R4, E.4): on the REST route the URL `{stackId}` IS the target stack and a body `stackId` is
  ignored** (a card sent with URL=source, body=target stayed in the source stack; URL=target without a
  body `stackId` moved it). To move a card to another stack with REST put the DESTINATION stack in the URL.
  The OCS route (`/ocs/.../cards/{id}/reorder`, body `stackId` + `order`) does honour the body stackId.
  (Original source reading, now disproved: body `stackId` wins over the URL. On `main` the URL parameter is
  renamed `currentStackId`; re-test there before assuming this holds.)
- Algorithm: the card's `stack_id` is set to the target first; then the target stack's cards (sorted by
  `order, id`, archived/deleted excluded, the moved card included) are walked with a counter `i = 0`:
  the moved card gets exactly `order`; every other card gets `i++`, with the value `order` skipped.
  Example: A0 B1 C2, move C to 0 gives C0 A1 B2; move A to 2 gives B0 C1 A2; `order` larger than the
  count leaves a gap (B0 C1 A5) but keeps the sort order correct.
- **Only the target stack is renumbered.** The source stack keeps its gaps (harmless).
- Done-column side effect when the stack changes (A.4.4).
- Response 200: an array of the target stack's card entities in their new order. It is **not**
  enriched (no labels/assignees); use it only for `id` and `order`, or refetch the stack. Because every
  sibling's `order` may change, update or refetch the whole stack after a reorder.
- 500 if the board or the moved card is archived; EDIT permission on card and target stack.
- Equivalent OCS call: `PUT /ocs/v2.php/apps/deck/api/v1.0/cards/{cardId}/reorder` with
  `{"stackId":7,"order":2}` (both required there).

#### A.4.6 Other card endpoints (not used by Forgor v1, listed for completeness)

**How Forgor uses this** — Leave assignments and attachments outside the v1 editor.

Assign/unassign users, dependent cards, attachments, clone (`POST /ocs/.../cards/{id}/clone`),
search. Out of scope by product decision.

#### A.4.7 Card-level timestamps for conflict detection

**How Forgor uses this** — Compare field values as timestamps can tie.

`ETag = md5(lastModified)` with one-second resolution (`Card::getETag`) **[src]**. Two edits in the
same second yield the same ETag.

### A.5 Comments (OCS)

**How Forgor uses this** — Reverse the newest-first results for chronological display and offer editing only on the current user's comments.

Base: `https://cloud.example.com/ocs/v2.php/apps/deck/api/v1.0/cards/{cardId}/comments`. Always add `?format=json` or
`Accept: application/json` **[live]**.

| Op | Request | Notes |
|---|---|---|
| List | `GET .../comments?limit=20&offset=0` | `limit` default 20, **capped at 200**; `offset` default 0. Order is **newest first** (verified with 4 comments: ids descending, `offset=1` skipped the newest) **[live]**. Past the end: `200` with `data: []`. |
| Create | `POST .../comments` body `{"message":"text","parentId":0}` | `message` max **1000 chars** (`IComment::MAX_MESSAGE_LENGTH`; longer gives 400). `parentId` optional (0 = top level; else a reply to a comment of the same card, else 400). READ permission suffices. 200 returns the comment. |
| Update | `PUT .../comments/{commentId}` body `{"message":"text"}` | **Only the author** (`actorType == users` and `actorId == current user`); anyone else gets 403 `Only authors are allowed to edit their comment.` Unknown comment 404. |
| Delete | `DELETE .../comments/{commentId}` | **Only the author** (same check, same message). 200 with `data: []`. |

Comment object **[live, docs]**:

```json
{"id": 1, "objectId": 2, "message": "...", "actorId": "{user}", "actorType": "users",
 "actorDisplayName": "{displayName}", "creationDateTime": "2026-03-10T10:23:07+00:00",
 "mentions": [{"mentionId":"{mention}","mentionType":"user","mentionDisplayName":"{name}"}],
 "replyTo": { ...same shape, one level only... }}
```

`replyTo` is present only for replies. There is no `editedAt` field. `actorDisplayName` is resolved by the server (falls back to `actorId`).
Pagination pattern: request `limit=50`, bump `offset` by the number returned until fewer than
`limit` come back. The card's `commentsCount` is in every card object **[live]**.

**Comment changes do not update any ETag.** `CommentService` never calls `ChangeHelper`, so a new
comment leaves the card, stack and board ETags unchanged **[src]**. Detect new comments with
`commentsCount` (it is part of the stack payload) and refetch the thread when a card is opened.

### A.6 Concurrency and change detection

**How Forgor uses this** — Read the item just before each write and merge three ways with it; nothing can make the write conditional, so the window between that read and the write stays open.

- **No conditional writes.** No Deck endpoint reads `If-Match` or `If-Unmodified-Since` (no occurrence
  in the repo; the controllers above take none). Every `PUT` overwrites; **last write wins**, at
  whole-record granularity for cards (A.4.3), per-field for board/stack/label. There is no 409/412.
  A concurrent edit made after your `GET` and before your `PUT` is silently reverted for any field
  you echo back. Mitigation: re-`GET` the single card immediately before the `PUT`; if you want a
  user-visible conflict notice, compare the fresh `ETag`/`lastModified` with the one the edit was
  based on and warn instead of writing.
- **Read validators [live]:**
  - `GET /boards` returns `ETag` (md5 of all board ids+ETags); with `If-None-Match` it answers **304**.
    Board `ETag = md5(lastModified)`, and `ChangeHelper::cardChanged/stackChanged/boardChanged` bump
    the board's `lastModified` on every card/stack/label/board write (one-second resolution)
    **[src]**. A 304 on the board list therefore means "no card in any board changed", except
    comments (A.5). This is the cheapest poll.
  - `GET .../cards/{cardId}` returns `ETag`, answers 304 on `If-None-Match` **[live]**.
  - `GET .../stacks` (list) has **no ETag** and ignores `If-None-Match` (200) **[live]**.
  - `If-Modified-Since` (IMF-fixdate, e.g. `Sun, 03 Aug 2019 10:34:12 GMT`): on `/boards` filters boards
    by `lastModified > since` (a future date gave `200 []`) **[live]**; on the stack list it returns
    **all stacks but only cards modified since** `since` **[src]**. It cannot report deletions or moves
    out of a stack, so use it only as an optimisation and do a full refetch on launch.
- Suggested sync: poll `GET /boards` with `If-None-Match`; on 200 refetch `GET /boards/{id}/stacks`
  only for boards whose `ETag`/`lastModified` changed (use `?details=true` list items); always refetch
  on app foreground after a write conflict.

### A.7 Cards with a due date across all boards (Today / Scheduled)

**How Forgor uses this** — Not called: every board's cards are in the local store (decision 11), so Today and Scheduled select dated cards there (`selectDueCards`) by local day. Neither the app nor the memory server implements the overview route; what follows only describes the server's API.

**Use the overview endpoint (1 request):**

```
GET /ocs/v2.php/apps/deck/api/v1.0/overview/upcoming        (OCS-APIRequest: true, Accept: application/json)
```

- Exists since Deck **1.1.0** (file `OverviewApiController.php` present at tag v1.1.0, absent at v1.0.0).
  Works on the reference server **[live]** (200).
- Response `ocs.data` is an object of **buckets** (a key is present only if it has cards):
  `overdue`, `today`, `tomorrow`, `nextSevenDays`, `later`, `nodue`. Bucket by `duedate` relative to the
  **server's** today (`Card::getDaysUntilDue`, server time zone); `later` is unbounded; `nodue` lists
  every open card without a due date (ignore it; it is the bulk of the payload).
- Each item is a card object **plus** `boardId` and `board: {id, title}` (no board colour, so map
  `boardId` to the board list you already have) **[live]**.
- Selection (`CardMapper::findToMeOrNotAssignedCards`) **[src]**: not archived, **not done**
  (`done IS NULL`), not deleted, stack and board not deleted, **board not archived**, and the card is
  **assigned to the current user or assigned to nobody**. A card assigned only to someone else on a
  shared board is excluded.
- Do not bucket on the client from these keys for the user's time zone: take the union of
  `overdue/today/tomorrow/nextSevenDays/later`, read `duedate`, and apply Forgor's own local-day logic.
  Anything past 7 days is in `later`, so Scheduled needs no extra request.
- **Do not use `GET /index.php/apps/deck/api/v1.0/dashboard/due`**: routed in `routes.php` but the
  controller method does not exist; it answers **500 HTML** **[live]**.

**Fallback** (if the overview call fails, or if completed due cards must show): `GET /boards`, drop
`archived` and `deletedAt > 0`, then `GET /boards/{id}/stacks` for each (N+1 requests; the spike
measured 2 per board incl. the list) and keep cards with `duedate != null`, `!archived`, `deletedAt==0`.
Include `done` ones if the UI shows completed due cards.

### A.8 Description Markdown (what an editor must round-trip)

**How Forgor uses this** — Keep the source Markdown intact until the user edits it.

Storage: `description` is a plain string of Markdown, max length is the DB text column (no API
validation) **[src]**. Who renders it:

1. **With the Nextcloud Text app**: Deck embeds the Text editor
   (`OCA.Text.createCollaborativeEditor({context:{type:'deck_card',id}})`, ProseMirror/TipTap), and
   Text writes the serialised Markdown back into `description` through `CardService::updateDescription`
   (`lib/Provider/TextContextProvider.php`) **[src]**.
2. **Without Text:** an EasyMDE source editor and a `markdown-it` preview with `linkify`, the
   `markdown-it-task-checkbox` plugin and `target=_blank` link attributes (`Description.vue`,
   `docs/Markdown.md`) **[src, docs]**.

So the flavour to honour is Text's (`src/markdownit/index.js@v35.0.4`): `markdown-it` with the
**`commonmark` preset, `html: false`, `breaks: false`**, plus:

| Construct | Markdown | Note |
|---|---|---|
| Headings `h1`-`h6` | `# ` ... `###### ` | ATX. |
| Bold / italic / inline code | `**b**` `*i*` (also `_i_`) `` `c` `` | |
| **Underline** | `__text__` | In Text `__` means underline (`<u>`), not bold; Deck's plain preview shows it bold. |
| Strikethrough | `~~text~~` | enabled. |
| Highlight | `==text==` | `markdown-it-mark`. |
| Links | `[t](url)`, autolinks `<url>`, bare URLs linkified | URLs containing `)` break (Deck issue 127): wrap in `<...>`. Reference links `[t][ref]` and `[ref]: url` are parsed (`referenceLinks.ts`). |
| Images / figures | `![alt](url)` | `markdown-it-image-figures`. |
| Bullet lists | `- ` / `* ` / `+ ` | the marker is preserved (`data-bullet`); keep the original marker. |
| Ordered lists | `1. ` | |
| **Task lists** | `- [ ] item` / `- [x] item` | regex `^ *\[([\sx])\] `, case-insensitive `x`. Deck counts checked items for a badge on the card. Lists mixing task and plain items are split (`splitMixedLists.js`). |
| Block quote | `> ` | |
| Code block | fenced ``` with optional language | |
| Horizontal rule | `---` `***` `___` | the marker is preserved (`data-markup`). |
| **Tables** | GitHub pipe tables with header row | `markdown-it-multimd-table` (`multiline: true`, `rowspan: false`, `multibody: false`): alignment row `:---:` and multi-line cells are valid. |
| **Callouts** | `::: info` ... `:::` with types `info`, `warn`, `error`, `success`, `question` | `markdown-it-container`. |
| Collapsible | `<details><summary>S</summary>` ... `</details>` on their own lines | the only raw HTML that is parsed (`details.ts`). |
| Hard break | two trailing spaces, backslash at end of line, or `<br>` | the syntax used is preserved. |
| Front matter | `---` YAML `---` at the very top | rendered as a code block. |
| Footnotes | `[^1]` and `[^1]: text` | |
| Math | `$inline$`, `$$block$$` | |
| Mentions | `@{user}` | |
| Wiki links | `[[Page]]` | |

A client that cannot edit a construct must still **preserve it byte-for-byte** (round-trip unknown
blocks as opaque text) so editing a card in Forgor never corrupts a table or callout made in the web
UI. Because `html: false`, raw HTML other than `<details>`, `<summary>` and `<br>` is shown as text.
Plain-text editors (e.g. the EasyMDE fallback) and the Deck preview ignore callouts, underline and
`==mark==`, so those render as literal characters there.

Open doubt: a card with an open collaborative Text session keeps its working copy in a Text
document; whether a REST `description` write is picked up by an already-open web editor was not
verifiable read-only. Treat concurrent web+app edits of the description as last-write-wins.

---

## Part B. CalDAV on Nextcloud (task lists)

**How Forgor uses this** — Discover the calendar home before addressing individual lists.

Base: `https://cloud.example.com/remote.php/dav/calendars/{user}/` (the calendar home; tsdav discovery
finds it from `/remote.php/dav/`). The server sends `DAV: 1, 3, extended-mkcol, calendar-access,
nc-calendar-trashbin, ...` **[live]**.

Discovery skips `/.well-known/caldav` and starts at `/remote.php/dav/` (`current-user-principal`, then
`calendar-home-set`): React Native's `fetch` cannot use `redirect: 'manual'`.

### B.0 What a task-list collection looks like **[live]**

**How Forgor uses this** — Include VTODO collections and exclude generated Deck calendars.

PROPFIND (Depth 1) on the calendar home returns, per list:

```xml
<d:resourcetype><d:collection/><cal:calendar/></d:resourcetype>
<d:displayname>Name</d:displayname>
<cal:supported-calendar-component-set><cal:comp name="VTODO"/></cal:supported-calendar-component-set>
<x1:calendar-color xmlns:x1="http://apple.com/ns/ical/">#007AFF</x1:calendar-color>
<x1:calendar-order xmlns:x1="http://apple.com/ns/ical/">0</x1:calendar-order>
<cs:getctag>{ctag}</cs:getctag>  (same value as d:sync-token)
<d:current-user-privilege-set>...write, bind, unbind...</d:current-user-privilege-set>
```

Facts observed on the reference server:

- **Mixed collections exist**: a calendar can support `VEVENT` and `VTODO` together. Select
  lists by "component set contains `VTODO`", as Forgor does. (Tasks shows these too.)
- `calendar-color` is stored **verbatim** (`CalDavBackend::$propertyMap`, string column). The six-digit form is `#RRGGBB`. **Verified (R4, E.7): `#RRGGBBAA` is stored and returned verbatim, also via PROPPATCH.** Apple clients and DAVx5 write `#RRGGBBAA` elsewhere; the Tasks
  web app strips the alpha when reading (`detectColor`: accepts `#rgb`, `#rrggbb`, with or without
  `#`, and `#rrggbbaa`, then keeps the first 7 characters). **Read both 6- and 8-digit forms (alpha last,
  ignore it); Forgor writes `#RRGGBBFF` (E.7).**
- `calendar-order` is an integer string with possible ties and gaps. Sort by order then
  name.
- Other collections in the home are not task lists: `inbox`, `outbox`, `trashbin`, subscriptions,
  `contact_birthdays`, and apps' calendars. **Deck boards can appear as read-only VTODO calendars named
  `app-generated--deck--board-{id}`** when the Deck "calendar" integration is on
  (`apps/dav/lib/CalDAV/ExternalCalendar.php`, `deck/lib/DAV/CalendarPlugin.php`). Exclude slugs starting with `app-generated--` or the app would show
  every Deck board twice.
- **Trashed calendars stay in the home listing** but with
  `resourcetype = <d:collection/><nc:deleted-calendar/>` and **without** `<cal:calendar/>`
  (`CalDavBackend::addResourceTypeToCalendar`) **[src]**. Always require `<cal:calendar/>` in the
  resourcetype; tsdav's `fetchCalendars` already does.

### B.1 Create a task list (MKCALENDAR)

**How Forgor uses this** — Create a VTODO calendar with its own slug and colour.

```
MKCALENDAR https://cloud.example.com/remote.php/dav/calendars/{user}/{slug}/
Authorization: ...
Content-Type: application/xml; charset=utf-8

<?xml version="1.0" encoding="utf-8"?>
<c:mkcalendar xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"
              xmlns:a="http://apple.com/ns/ical/" xmlns:oc="http://owncloud.org/ns">
  <d:set><d:prop>
    <d:displayname>Groceries</d:displayname>
    <a:calendar-color>#FF9500</a:calendar-color>
    <a:calendar-order>3</a:calendar-order>
    <c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set>
  </d:prop></d:set>
</c:mkcalendar>
```

- **Response: `201 Created`**, empty body **[src: Sabre `CalDAV\Plugin::httpMkCalendar`]**.
- `{slug}` is chosen by the client and **never changes** (rename does not move it). Use a random id
  (UUID v4, lower case). Slug collision gives **405 Method Not Allowed** ("The resource you tried to
  create already exists"), and that includes the slug of a **trashed** calendar, which stays reserved
  until it is purged (`getChild` uses `getCalendarByUri` without a `deleted_at` filter; DB unique key
  `(principaluri, uri)`; Sabre `Server::createCollection`) **[src]**. Reserved names:
  `contact_birthdays`, `trashbin`.
- Without `supported-calendar-component-set` Nextcloud creates `VEVENT,VTODO,VJOURNAL`
  (`CalDavBackend::createCalendar`), a list the Calendar app would show too. **Always send VTODO only.**
- The Tasks web app creates lists with **extended MKCOL** (`MKCOL` + `<d:mkcol>` body with
  `resourcetype = collection + calendar`, plus `oc:calendar-enabled = 1`), not MKCALENDAR
  (`cdav-library@v2.6.2 calendarHome.createCalendarCollection`); both end in the same backend call.
  Its slug is the display name slugified plus a numeric suffix on collision.
- Sent as the full `d:set/d:prop`; `displayname` is stored in the calendars table (not a dead
  property).
- Verify afterwards with a PROPFIND (`getctag` present, `calendar-color` echoed).

### B.2 Rename, recolour, reorder (PROPPATCH)

**How Forgor uses this** — Inspect individual property statuses and refresh list metadata.

```
PROPPATCH https://cloud.example.com/remote.php/dav/calendars/{user}/{slug}/
Content-Type: application/xml; charset=utf-8

<?xml version="1.0" encoding="utf-8"?>
<d:propertyupdate xmlns:d="DAV:" xmlns:a="http://apple.com/ns/ical/">
  <d:set><d:prop>
    <d:displayname>Errands</d:displayname>
    <a:calendar-color>#34C759</a:calendar-color>
    <a:calendar-order>2</a:calendar-order>
  </d:prop></d:set>
</d:propertyupdate>
```

- **`207 Multi-Status`** with one `<d:propstat>` per property (`200 OK` each). Check each status.
- Supported on the list itself, written by `CalDavBackend::updateCalendar` for `displayname`,
  `calendar-description`, `calendar-timezone`, `calendar-color`, `calendar-order`, `schedule-calendar-transp`,
  `nc:deleted-at`, default-alarm props **[src]**. The slug and `supported-calendar-component-set` cannot
  be changed.
- The Tasks web app writes `calendar-order` as the index in the sorted list and updates colour and name
  with one PROPPATCH (`calendars.js` `setCalendarOrder`/`renameCalendar`).
- Reordering lists: send the new `calendar-order` for each affected list (no server-side renumbering).
  A PROPPATCH changes the list's `getctag`/sync-token but not any task ETag.
- On a list **shared with** the user, `Calendar::propPatch` skips the base class: changes go into the
  per-user `properties` table instead (name/colour/order become that user's private override).

### B.3 Delete a task list (trash bin)

**How Forgor uses this** — Never delete a calendar that holds events or journal entries; keep permanent deletion for throwaway test cleanup.

Before each `DELETE` Forgor asks for what else the calendar holds (`CalDavCollections.holdsOther`), once for `VEVENT` and once for `VJOURNAL`:

```
REPORT https://cloud.example.com/remote.php/dav/calendars/{user}/{slug}/
Depth: 1

<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop><d:getetag/></d:prop>
  <c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"/></c:comp-filter></c:filter>
</c:calendar-query>
```

- `207` with one `d:response` per object, none when there is none. A filter on the component alone is answered from the index (`calendarobjects.componenttype`) without reading the objects; asking for "anything but VTODO" would read them all **[src]**. Not tried on a server yet ([how to](live-scripts.md#trying-the-check-for-events)).
- Every list is asked about, also one whose `supported-calendar-component-set` is only `VTODO`: the server checks the set on a `PUT`, but a WebDAV `MOVE` of an object from another calendar goes through `Calendar::moveInto`, which doesn't look at it, so such a list can hold an event **[src]**.
- Kinds other than `VEVENT` and `VJOURNAL` aren't asked about. Sabre refuses a `PUT` of an object without a `VEVENT`, `VTODO` or `VJOURNAL` **[src]**, so none is expected (known gap, [conflicts.md](conflicts.md) #56).
- `{DAV:}owner` in the listing is the owner's principal for a calendar shared with the user, unlike `{DAV:}current-user-principal`. A `DELETE` there only removes the user's share: the calendar and its events stay with the owner **[src]**. Forgor refuses it all the same, in words that fit (`TaskListInfo.shared`).
- Objects in the trash bin don't count, as they don't show in a query.

```
DELETE https://cloud.example.com/remote.php/dav/calendars/{user}/{slug}/
```

- `204 No Content`. **By default the list is soft-deleted** (`calendars.deleted_at = now`): it moves to
  the Nextcloud trash bin and its resourcetype changes (B.0); tasks stay inside. Default retention is
  **30 days** (`RetentionService::DEFAULT_RETENTION_SECONDS`; the admin app value
  `calendarRetentionObligation` = `0` disables the trash bin and deletes at once) **[src]**.
- **Permanent delete:** add the request header `X-NC-CalDAV-No-Trashbin: 1`
  (`CalDAV/Trashbin/Plugin.php`: it flags the calendar `disableTrashbin()` before the method runs)
  **[src]**. This is what a script must use to clean up its "Spike Test" throwaway lists; otherwise
  the slug stays blocked (B.1).
- The trash bin is browsable at `{home}/trashbin/` with `restore/` and `objects/` sub-collections
  **[live]** (restoring is a `MOVE` of the trashed entry into `trashbin/restore/`; not used by Forgor).
- Deleting a **task** (`DELETE` on an object) also goes to the trash: the object is renamed
  `{name}-deleted.ics` with `deleted_at` set and **no longer appears in calendar-query/sync**
  (`deleteCalendarObject`, queries filter `deleted_at IS NULL`). A later `PUT` of the same UID into the
  same calendar first purges the trashed copy (`createCalendarObject`) **[src]**.
- Sharees' "delete" only unshares.

### B.4 Dead (custom) properties on a calendar (e.g. a list icon)

**How Forgor uses this** — Ask for `{urn:forgor}list-icon` explicitly and keep a local fallback.

**Yes, supported.** Nextcloud's `CustomPropertiesBackend` (a Sabre `PropertyStorage` backend,
`apps/dav/lib/DAV/CustomPropertiesBackend.php@7764ef4`) stores any property it is asked to
`PROPPATCH` and that Sabre's calendar node did not claim, in the `properties` table keyed by
`(userid, propertypath, propertyname)` **[src]**. Rules found in the source:

- **Deny list** (never stored/returned): `{DAV:}getcontentlength|getcontenttype|getetag|
  quota-used-bytes|quota-available-bytes|getlastmodified|creationdate|displayname`,
  `{http://open-collaboration-services.org/ns}share-permissions`.
- **Namespace filter:** anything in `http://owncloud.org/ns` or `http://nextcloud.org/ns` is rejected
  unless it is `calendar-enabled`/`enabled`. **Every other namespace is allowed**, so a private
  namespace such as the app's own URI (`urn:forgor`) is fine. (Note `http://nextcloud.com/ns`, with
  `.com`, is a different string from the filtered `.org`; do not use either.)
- **Value types:** a plain-text value is stored as a string; an element with child XML becomes a
  `Complex` value stored as XML; arrays of scalars and a few Sabre classes are serialised. Use a
  **plain text value with no surrounding whitespace** (e.g. an SF Symbol name or an emoji).
- It works only for the owner's own path; the property is **per user** (`userid` column), so on a
  shared list each sharee has their own value.
- **Lifecycle:** the Sabre plugin deletes all stored properties of a path on `afterUnbind` (when the
  node is deleted), and **a soft delete into the trash bin is an unbind**, so a list's icon is lost if
  the list is trashed and restored. `MOVE` of the collection carries the properties along
  (`afterMove`). Long paths (> 250 chars) are hashed.
- Must be requested **by name** in a PROPFIND: unknown properties are not part of `allprop`
  (`get404Properties()` only handles requested names).

Write:

```xml
<d:propertyupdate xmlns:d="DAV:" xmlns:f="urn:forgor">
  <d:set><d:prop><f:list-icon>checklist</f:list-icon></d:prop></d:set>
</d:propertyupdate>
```

Read (Depth 1 on the home returns all lists in one request; the backend pre-caches calendar
properties for the home listing):

```xml
<d:propfind xmlns:d="DAV:" xmlns:f="urn:forgor"><d:prop><f:list-icon/></d:prop></d:propfind>
```

An unset property comes back in a `404 Not Found` propstat. Remove with `<d:remove><d:prop><f:list-icon/></d:prop></d:remove>`.
**Verified (R4, E.1):** the PROPPATCH returns 207/200, the value reads back (Depth 0 and Depth 1 on the
calendar home) when requested by name, an unset one is a 404 propstat, and `allprop` does not include it.

### B.5 Moving a task between lists

**How Forgor uses this** — Move each subtree member with overwrite disabled and reconcile both lists.

**WebDAV `MOVE` of a calendar object across calendars of the same user is supported.**

```
MOVE https://cloud.example.com/remote.php/dav/calendars/{user}/{src-slug}/{uid}.ics
Destination: https://cloud.example.com/remote.php/dav/calendars/{user}/{dst-slug}/{uid}.ics
Overwrite: F
```

- Implemented by `Calendar::moveInto` -> `CalDavBackend::moveCalendarObject` (an `UPDATE calendarobjects
  SET calendarid, uri`): it keeps the row, the `etag`, the data and the `uid`, writes a delete-change
  in the source sync log and a create-change in the target **[src]**. The Tasks web app uses exactly
  this (`task.dav.move(calendar.dav)` -> `MOVE` with `Destination`, `Overwrite: F`, `Depth: Infinity`,
  `cdav-library request.js`; it also refuses to move between collection types).
- Success is **`201 Created`** (`204` with `Overwrite: T` on an existing target); the response has no
  body. After a move the object **URL changes** (new collection segment); the ETag was unchanged in E.2. A client can confirm it with `PROPFIND getetag` or `HEAD`.
- **UID uniqueness is per calendar, not per user.** `findCalendarObjectByUid($calendarId, $uid)` queries
  only the target calendar; a clash raises `UidConflict` -> **`409 Conflict`** with
  `<cal:no-uid-conflict><d:href>existing-object</d:href></cal:no-uid-conflict>`. The same check
  applies to `PUT` (create) **in the same calendar** (so a second object with an existing UID in the same list returns 409; a `PUT` with
  `If-None-Match: *` to an existing URL returns 412 **[infer, standard Sabre]**) **[src]**.
- Alternative without `MOVE`: `PUT` the full text into the target list under the same UID, then `DELETE`
  the old one. Both orders work because uniqueness is per calendar; **do the `PUT` first** so a failure
  never loses the task. The cost: a new resource (new object id), the old one goes to the trash bin
  (`{name}-deleted.ics`), and other clients see a delete + create instead of a move.
- If `moveInto` returns false (it logs and swallows any exception, including `UidConflict`), Sabre falls
  back to copy-then-delete in `Tree::move`; the copy then fails with the same 409.
- **Subtasks:** `RELATED-TO;RELTYPE=PARENT:{parent-uid}` references the parent by UID, so it is
  unaffected by a move. A task and its subtasks live in the **same** collection by convention; moving
  only the parent would orphan the children's tree view (the web app hides a child whose parent is not
  in the same list). **Move the whole subtree.**
- **What the Tasks web app does** (`src/store/tasks.js` action `moveTask`, **[src]**): refuses read-only
  source lists, and tasks whose `CLASS` is not `PUBLIC` when either list is shared with the user;
  does nothing if the target is the same list; **first moves every subtask recursively** (each with the
  moved task as `parent`), then `MOVE`s the task itself, updates its local calendar, and finally
  `setTaskParent(task, parent)` (so the moved task is re-parented or detached to the root: it writes
  `RELATED-TO` if the parent changed). Subtasks are moved depth-first before the parent, in parallel
  (`Promise.all`).
- **Verified (R4, E.2):** `MOVE` gives 201, the ETag is unchanged, the old URL is 404, the source list is
  empty. A `PUT` of the same UID into another list while it still exists elsewhere is accepted (201).

### B.6 Writing a task **[live]**

**How Forgor uses this** — Send exactly the codec's ICS with explicit preconditions.

- Create is `PUT` with `If-None-Match: *`, update is `PUT` with `If-Match: <etag>`, delete is `DELETE` with
  `If-Match`. A `404` on delete counts as done (same end state).
- **`PUT` returns an `ETag`** (Sabre), so no refetch is needed after a write. Refetch only when it is
  missing (see the recovery policy in Part D).
- `LAST-MODIFIED` and `DTSTAMP` have **second precision**: two edits within the same second produce equal
  stamps. Do not use them to order edits.

---

## Part C. How the Nextcloud Tasks web app writes VTODOs (the behaviour Forgor must interoperate with)

**How Forgor uses this** — Patch the existing component tree to preserve foreign fields.

Source: `nextcloud/tasks@v0.18.1` `src/models/task.js`, `src/store/tasks.js`, `src/store/storeHelper.js`
(ical.js based). The app rewrites the whole VCALENDAR with `ICAL.stringify(jCal)` and `PUT`s it with
`If-Match: <etag>` (cdav-library `DavObject.update`). Every setter below also calls `updateLastModified`
(`LAST-MODIFIED` and `DTSTAMP` = now, UTC `Z`).

**Apple Reminders syncs the same lists.** When it completed a task it rewrote the whole resource (its own
`PRODID`, `CALSCALE` and property order) and kept `UID` and `X-APPLE-SORT-ORDER`; the codec round-trips that
resource (a fixture in `src/model/__tests__/fixtures/nextcloud/`). A second client writing the same tasks
means `412` conflicts happen in real use, not only in tests.

Interoperability cases **[live]** include Apple and other client PRODIDs. Completion, creation and modification timestamps can be
UTC `...Z`; `DUE`/`DTSTART` appear as `;VALUE=DATE`, as `;TZID=...` (with a `VTIMEZONE` component) and
as floating `DTSTART` (no zone, no `Z`); Apple adds `VALARM`, `X-WR-ALARMUID`, `X-APPLE-SORT-ORDER` and
`X-APPLE-ALTERNATIVE-DUE-DATE-FOR-CALENDAR`; `RELATED-TO;RELTYPE=PARENT`, `RRULE` (monthly/weekly with `UNTIL`, yearly `BYDAY`) and `STATUS:COMPLETED|NEEDS-ACTION` also occur. Read all three time forms.

### C.1 DUE and DTSTART

**How Forgor uses this** — Write new timed values in UTC and keep all-day values as dates.

- **Timed:** `ICAL.Time.fromJSDate(date, true)` = **UTC with `Z`**, e.g. `DUE:20260301T090000Z`.
  **No `TZID`, no floating time, and the app never adds a `VTIMEZONE`** (`momentToICALTime` in
  `storeHelper.js`).
- **All-day:** `ICAL.Time.fromDateString('YYYY-MM-DD')`, serialised as `DUE;VALUE=DATE:20260301`.
  The date string is taken from the browser-local date of the picked moment.
- **Reading** accepts anything ical.js parses (floating, `TZID`, UTC, DATE); `allDay` is
  `(due || start).isDate`.
- A property is only rewritten when the user changes that date (or date normalization changes it, see the
  value-type rule below); untouched `TZID`/`VTIMEZONE` data from
  other clients is left in the resource (the whole component is re-serialised by ical.js, which keeps
  unknown properties and sub-components). When the user changes a date the new value is UTC or DATE,
  even if the old one had a `TZID`.
  - **Forgor differs in one case:** a multi-select day move (Date on several reminders) keeps the due's
    existing form. A `TZID` DUE stays `TZID` (same wall clock on the new day, resolved in that zone) and a
    floating DUE stays floating; a UTC DUE stays UTC; an all-day or missing DUE becomes the plain `DATE`.
    The first-occurrence rule of RFC 5545 is kept for a repeated wall time, and a wall time that does not exist
    that day (spring-forward gap, e.g. Berlin 02:30) becomes the first valid instant after the gap (03:00). Do not "fix" this back to UTC/DATE. The picker and the
    details sheet still write UTC or `DATE`.
  - `DTSTART`, when `normalizeDates` shifts it, is always written as UTC (or `DATE`), so a day-moved
    `TZID` task can end with `DUE;TZID=...` next to a UTC `DTSTART`. That is valid.
  - **One value type for the pair.** Forgor keeps `DUE` and `DTSTART` both `DATE` or both date-time, like the
    web app's single `allDay` flag. After an edit, if the types differ, the date that was **not** edited is
    converted to the edited one's form (to all-day = its local date; to timed = local midnight of that date,
    as UTC). This applies with or without a previous value: it covers a Date set on a `DTSTART`-only timed
    task, the details Date toggle, and an all-day `DTSTART` with a timed due. Verified live on the "Spike
    Test" list: sabre refuses a timed `DTSTART` with `DUE;VALUE=DATE` (HTTP 415, matching sabre's
    "value type must be identical for DUE and DTSTART" rule), and accepts the aligned pair. A mixed pair another client wrote is left
    alone until one of its dates is edited. If the anchor (`DUE`, else `DTSTART`) changes type, a `UNTIL` in the
    `RRULE` is rewritten to the same type (end day kept, a timed one is local 23:59:59 as UTC) so the series
    does not end one occurrence early.
- **Toggling all-day** converts both `DTSTART` and `DUE`: to timed = local midnight of that date as UTC;
  to all-day = the date part as seen in the browser time zone.
- **`DTSTART <= DUE` is kept by shifting, not by refusing** (`tasks.js` mutations `setDue`/`setStart`):
  - setting `DUE` earlier than `DTSTART` moves `DTSTART` back by the same amount
    (`start -= currentDue - newDue`), or `DTSTART = DUE` if there was no previous due;
  - setting `DTSTART` later than `DUE` moves `DUE` forward by `newStart - currentStart` (or `DUE = DTSTART`
    without a previous start);
  - removing either date leaves the other; removing the last of both also removes `RRULE`.
  Nothing enforces the order when another client wrote it, and load does not repair it.
- Setting a recurrence rule on a task with no dates sets `DTSTART` = now first (Thunderbird compat).

Forgor mapping: this matches the existing `src/model/vtodo.ts` (`DATE` -> `VALUE=DATE`, instant -> UTC
`Z` via `fromJSDate(..., true)`), except for the day move and the pair alignment described above. Do not add
`TZID` or a `VTIMEZONE` component. An existing `VTIMEZONE` component is always kept. A `TZID` on a date property
is kept only while Forgor does not rewrite that property: a user edit of the date replaces it (UTC or `DATE`), a
day move keeps it, and the pair alignment replaces the untouched partner's `TZID` with the edited date's form.
The `RRULE` is read and written through ical.js's property model (parameters, quoting and folding are ical.js's).
When the anchor changes type and the user did not touch the repeat, only the `UNTIL` value is rewritten; every
other rule part, any unknown or `X-` part and their order stay as ical.js read them, and the property's
parameters stay. When the user edits the repeat, the new rule replaces the old one and only the property's
parameters are kept.

### C.2 Completing one occurrence of a recurring task

**How Forgor uses this** — Advance the master when possible and close the final occurrence.

Trigger: `setPercentComplete(task, 100)` for a task with `isRecurring` and a parsed RRULE ->
`handleRecurringTaskCompletion` (`tasks.js`; added by the commit "Add recurring tasks support (#3021)", present in v0.18.1).
Before that it completes all open **subtasks** (each to 100) first.

Algorithm as coded, in order:

1. `instanceDate = DUE || DTSTART`. If the task has neither: it is completed like a plain task
   (`PERCENT-COMPLETE:100`, `COMPLETED`, `STATUS:COMPLETED`) and **nothing advances**.
2. It builds a **separate `VTODO` "exception" resource**: same `UID`, `SUMMARY`, `DESCRIPTION`,
   `LOCATION`, `URL`, `PRIORITY`, `CLASS`; `STATUS:COMPLETED`, `PERCENT-COMPLETE:100`, `COMPLETED:now`;
   `RECURRENCE-ID` = the instance date as **floating local time** (UTC values are converted to the
   browser's local wall clock first); `DUE`/`DTSTART` copied in the same floating form;
   `CREATED/LAST-MODIFIED/DTSTAMP` now; `PRODID:-//Nextcloud Tasks`. **It then dispatches the Vuex
   action `appendTaskToCalendar`, which is not defined anywhere in the repository** (checked in `src/`
   at v0.18.1 and `main`: one call site, zero definitions). Vuex 4 ignores an unknown action
   (`dispatch` logs only in dev builds and returns `undefined`), so in production **the exception is
   never written to the server**. The resource the web app ends up writing is only the master (step 3-5).
   Consequence: the web app keeps **no completion history**, and a `RECURRENCE-ID` component in the
   resource can only have been written by another client (Thunderbird, Apple). Forgor's codec must
   preserve such components untouched, as `vtodo.ts` already states, and must not depend on writing
   them. (If a later Tasks release defines that action, the exception it writes follows this shape.)
3. **`COUNT`:** if the rule has `COUNT` and it is **<= 1** (this was the last occurrence): the master is
   completed as a normal one-shot: `PERCENT-COMPLETE:100`, `COMPLETED:now`, `STATUS:COMPLETED`; `DUE`,
   `DTSTART` and `RRULE` stay as they are. Done.
4. Otherwise it computes the next occurrence: iterate the RRULE (as `ICAL.Recur`) from the instance date
   as a floating time, take the first result, and **skip it if it falls on the same Y/M/D as the
   instance** (so a task due on a valid occurrence moves to the following one; a due date that is not a
   valid occurrence moves to the first valid one). `UNTIL` is honoured by the iterator.
5. **If there is a next occurrence:** the local-wall-clock result becomes the new `DUE` (via the
   normal `setDue` rules and `allDay` kind, i.e. UTC `Z` or `VALUE=DATE`). If both dates exist,
   `DTSTART = newDue - (oldDue - oldStart)` (the span is kept; if only `DTSTART` existed, it alone is
   advanced). The master is reset to open: `PERCENT-COMPLETE` removed, `COMPLETED` removed and
   **`STATUS` removed** (not `NEEDS-ACTION`, unlike un-completing a plain task), and **`COUNT` is
   decremented by 1** in place. Saved with one `PUT` (If-Match). `COMPLETED` is therefore never left on
   the master of an ongoing series.
6. **If there is no next occurrence** (series ended by `UNTIL`, or no valid occurrence): **nothing
   is written at all** (the code comment says "keep task completed", but the function returns without
   a save). The task stays open and unchanged on the server: a defect of the web app. For Forgor,
   completing the last occurrence of an `UNTIL` series should behave like step 3 (mark the master
   completed: `STATUS:COMPLETED`, `COMPLETED`, `PERCENT-COMPLETE:100`), which is what the web does for
   `COUNT`.

Reading side: a component with `RECURRENCE-ID` is an exception instance; the web ignores its `RRULE`
and shows it as its own task. Un-completing a master that has `RRULE` is a plain un-complete (step "plain
task" below).

Reading: a task counts as completed if `COMPLETED` is set **or** `STATUS` is `COMPLETED`; `STATUS:CANCELLED`
also counts as closed (the web calls it "closed" for the cascade), and `vtodo.ts` reads it the same way.

Plain (non-recurring) completion for reference (`task.complete` setter, also what `vtodo.ts` mirrors):
complete = `PERCENT-COMPLETE:100` + `COMPLETED:<now UTC>` + `STATUS:COMPLETED`; un-complete = remove
`COMPLETED`, remove `PERCENT-COMPLETE` (0 is never written), `STATUS:NEEDS-ACTION`. Partial progress
(1..99) uses `STATUS:IN-PROCESS`; Forgor has no partial progress and must preserve an existing value.
Un-completing a task also un-completes its completed **parent**; completing a task completes all its
open subtasks.

### C.3 DESCRIPTION: Markdown?

**How Forgor uses this** — Edit reminder notes as plain text.

**Yes.** `src/components/AppSidebar/NotesItem.vue` renders the note with `markdown-it`
(`linkify: true`, `breaks: true`), `markdown-it-emoji` (`:smile:` shortcodes), `markdown-it-link-attributes`
(`target=_blank rel=nofollow`) and `markdown-it-task-lists`, sanitised with DOMPurify. It is **edited as
plain text in a `<textarea>`** (`maxlength` 100000), not a rich editor; the preview is read-only
(checkboxes are not wired to write back). Writing the note removes `X-ALT-DESC` and replaces the
`DESCRIPTION` property (delete + add, to avoid stale parameters). So Markdown typed in Tasks is shown
formatted there, and `breaks: true` means a single newline is a line break (CommonMark would not).
Forgor preserves the original notes until edited. The codec drops `X-ALT-DESC` on a notes edit.

### C.4 CATEGORIES and URL

**How Forgor uses this** — Round-trip tags and links separately from notes.

- **Tags = `CATEGORIES`.** Read: **all** `CATEGORIES` properties, each split into its comma values,
  concatenated (`getTags`). Write (`tags` setter): if none exists, **one** property with all tags
  comma-separated (`CATEGORIES:a,b`, ical.js `setValues`); if exactly one exists, it is overwritten;
  if several exist, removed tags are dropped from each, emptied properties are deleted, and new tags
  are appended to the first. An empty list removes every `CATEGORIES`. So the canonical written form is
  a single comma-separated property; multiple properties are tolerated and preserved. New-task text like
  `Buy milk #home #errand` is parsed into tags with `/(?:^|\s)+#([^\s#]+)/` (tags cannot contain `#` or
  spaces).
- **URL** is a single `URL` property (`customUrl`); set -> `updatePropertyWithValue('url', ...)`, `null`
  removes it. There is no multi-URL handling. The web also keeps `LOCATION`, `CLASS`, `X-PINNED:true`,
  `X-OC-HIDESUBTASKS`, `X-OC-HIDECOMPLETEDSUBTASKS` and alarms; all must survive untouched.
- `X-APPLE-SORT-ORDER`: the web sets it on drag-reorder but **never on create**; when absent its default is
  the seconds from 2001-01-01 to `CREATED` (already in `vtodo.ts`), about 8.2 × 10⁸ for tasks created now.
  Forgor always writes it on create. Web drags step by ±1, so gaps are often 1 and Forgor's midpoint
  strategy then renumbers the whole sibling list (one `PUT` per sibling, see `CONTRACT.md`) **[src]**.
- The web shows this order only in its **Manual** sort mode, which is not its default. A reorder made in
  Forgor is on the server but looks lost on the web until the list is switched to Manual.
- `RELATED-TO` for the parent: the first `RELATED-TO` whose `RELTYPE` is `PARENT` or missing; setting
  a parent updates that one in place, or adds a new property so `CHILD`/`SIBLING` entries are not
  overwritten (`related` setter).

---

## Part D. Implementation checklist

**How Forgor uses this** — Apply these findings when changing the client or integration scripts.

- Read the card before PUT and preserve untouched fields (E.3). Set done independently of explicit moves.
- Represent date-only Deck dues as local 23:59 converted to UTC (E.5). Group dated cards by local day from the store, not from the server's upcoming buckets (A.7).
- Scope write tests to "Spike Test" resources. Permanently delete temporary calendars, reuse the test board (E.9), and delete the throwaway "Spike Test <timestamp>" board `nc:boards` creates.
- Write collections only as direct children of the discovered calendar home, and inspect every propstat of a
  `207`: a multi-status can hide a failed property (B.2).
- Skip resources that contain only exception components (`RECURRENCE-ID` without a master): they are another
  client's instance (C.2).

### Client recovery policy

These are Forgor decisions. The server provides no guarantee that a request whose response was lost failed. Every change is stored on the device before it is sent, so this policy also holds across restarts; how conflicts are merged and shown is in [Behaviour rules](behaviour-rules.md#sync-and-conflicts).

**CalDAV** — Keep the original edit base across refreshes and store the payload of every PUT as `uncertain` before sending it. After a 412, GET the resource. If the fresh copy matches a stored candidate (UID and parsed fields), an earlier write landed: adopt its ETag and continue. Otherwise merge three ways (`mergeTask`: the base, the local copy, the fresh copy). Without conflicts, write the result onto the fresh ICS with `If-Match` on the fresh ETag, and loop on another 412 (at most three merges per write). With conflicts, apply the merged fields, hold the task and record a conflict; it is not sent until the conflict is resolved. A local edit of a task gone from the server is `editedDeleted`; a local delete that meets a 412 deletes anyway when the server only changed order, stamps or properties Forgor doesn't show, and is otherwise `deletedEdited`. A PUT answered without an ETag is read back: the same fields confirm it, other fields are a change made after it (`stale`, merged as after a 412), and a failed read leaves the payload stored as `uncertain`.

A create (`If-None-Match: *` at a file name claimed on the device) that meets a 412 reads that file: the same UID is an earlier try that landed (adopted when it matches a candidate, else merged); another UID takes a fresh file name (`taken`, once per pass); a vacant file is tried again twice, then the failure counts as transient (decision 10).

**Lists** — A list is created at an address claimed on the device and stored, marked `attempted`, before its MKCALENDAR. A 405 or 409 means the address is taken: after a try that may have landed the list there is adopted, otherwise another address is claimed and stored before the next try (at most three). Its tasks go out once the list is confirmed (its create answered, or listed). Before a list's DELETE, its tasks are read again when they were never read or the ctag moved since (`contentToken`); a task Forgor didn't know (new, or another ETag) asks first (`containerDeleteChanged`). Directly before the DELETE the calendar is asked for events and journal entries (B.3): with any it isn't deleted, and an answer that fails or can't be read sends no DELETE. A list missing from discovery or turned read-only with unsent work becomes `containerGone` or `readOnly`.

**Deck** — Deck has no conditional writes (A.6), so the sync engine reads before every write and keeps no op queue: what waits to be sent is a row's state against its stored base. Each pass lists the boards (a 404 means the server has no Deck app: no boards, and the boards step skips quietly), then reads every board whose `lastModified` changed or that has changes to send. Every board, column, tag and card write reads the item fresh in the same pass, merges base, local and fresh, and writes only the fields that differ from the fresh read; nothing is written when the cloud already has the result. A card edit is a GET of the card, then the tag assign and remove calls, then one full PUT built from that read plus the merged fields (so owner, start date, type and order survive). A change the cloud makes between that read and the write can still be overwritten: this race window cannot be closed on the client. Within a board the pass sends column and tag creates, renames and order first, then card moves and the cards' other changes, then column and tag deletes, then comments. Deck answers a missing id with 403 or 404; tell gone from forbidden by reading the container again (a card GET that 404s is looked up in the stack listing: still listed, it is read at its place; absent, the edit is `editedDeleted`: Restore with My Edits, as a new card, or Accept Deletion). Deck answers some refusals with a 500 and a readable message ("Operation not allowed. This board is archived.", "Label does not exist"): the transport maps the known ones to fixed wording (`DeckRefusal`, never the body itself) and they refuse the change at once. Offline and sign-in failures end the pass without counting an attempt; other 5xx, 408, 429, a request without an answer while others get one, and non-HTTP errors count an attempt and refuse the change on the fifth (`MAX_ATTEMPTS`); any other 4xx refuses it at once. A refused change waits in a `readOnly` conflict with Try Again and Discard My Change (which rolls it back).

**A board's move to the device** — Directly before its DELETE the board is read (A.1) for whom it is shared with (without the user, and with its owner when that is someone else), then both stack lists (A.3) for archived cards with their attachments, and the attachments, assigned people and start dates of the others. Any the user wasn't told about ask first (#55); offline ends the pass, any other failure or an answer that doesn't say counts as a failed delete and sends no DELETE.

**What counts as offline** — expo/fetch has no error codes: a failed request rejects with an `Error` "fetch failed: <system text>", a body that breaks off with the text alone. Android's text is the exception with its class (`java.net.SocketException: Connection reset`; without it for a body, which is read as a stream), iOS's a sentence (`The network connection was lost.`, in English as the app has no other language). `data/errors.ts` lists the texts of a missing connection (`OfflineError`: no network, unknown host, refused or unreachable) and those of a request without an answer (`NoAnswerError`: a timeout, a reset or broken connection, a TLS connection the other side closed, also in its handshake). The second kind is offline only when the server answered nothing else in the pass, else it counts ([decision 10](conflicts.md)); anything not listed stays a failure that counts: a refused redirect (`Redirect is not allowed…`), a cancelled or aborted request, a certificate or TLS failure, cleartext refused by the system. Recheck the list against `node_modules/expo` (`android/src/main/java/expo/modules/fetch`, `ios/Expo/Fetch`) at an SDK upgrade.

**Time limit** — expo/fetch has none: on Android every timeout of React Native's OkHttp client is 0, and on iOS the request's is 0. `accountFetch` (`data/requestLimit.ts`) therefore ends a request with a `NoAnswerError` and aborts it once the server was silent for 60 s, before its answer or within the body. The time starts again with every piece of the body, so a long listing on a slow line isn't cut off. The progress of an upload can't be seen, but the app only sends small texts and no attachments. A timer that fires late, because the phone slept, starts again once: the answer may be there already. The start of Login Flow v2 and revoking an app password have the same limit (`data/loginFlow.ts`). Its polls have none, because the server gives the account only once and a request given up could be the one that gets it.

**Uncertain creates** — A card, column or board create is stamped (`sent`: device time and the ids its container already had) and stored before its POST. If the answer was lost, the next run lists the container first and adopts an item that wasn't known, isn't another row's, has the title (and colour, for boards) and was modified no earlier than the stamp less 15 minutes (`ADOPT_WINDOW_S = 900`: the stamp is device time, `lastModified` server time). Without a match the POST did not commit and is sent again; one that the server still carries out later gives a second item ([known gap](conflicts.md#decisions)). A tag create always reads the board first and adopts a tag with the same name (`tagKey`), so a lost answer can't make a second one.

**Comments** — A new comment is stamped and stored before its POST. Never auto-resend a POST that may have been delivered: any POST failure but a sign-in refuses the comment with “This comment may already be posted.”, and keeps its text for Try Again or Discard My Change. After an offline failure or a request without an answer it re-lists once and adds “A matching comment appeared.” for a previously unseen own comment with identical text, regardless of timestamp. A stamp found at launch (the app stopped while the POST was out) refuses it with “Couldn't add a comment. This comment may already be posted. Sending it was interrupted.” Try Again posts it exactly once, and can duplicate a late commit; a discarded new comment goes back into its card's composer when that is empty. Only my own comments are edited or deleted. An edit merges three ways on words with the comment as listed now.

**Session** — An HTTP or OCS 401 ends the pass (`auth`) and pauses every pass until Sign In Again (the same account only) connects anew; the transport never replays requests. Nothing pending is lost: the next pass starts from the stored rows, so a card write again reads the card before its full PUT. Removed or read-only lists with unsent work stay as conflicts with Discard and Copy, and so does unsent text for cards gone in the cloud. A resolution is applied as a local change at once, so nothing it discards is sent afterwards.

Input handling (date suggestions, inline drafts, staged details) is in [Behaviour rules](behaviour-rules.md#editing-and-data). The two-line board preview leaves the full Markdown intact.

## Part E. Results of the write checks (R4)

**How Forgor uses this** — Treat these write results as stronger evidence than source inferences for the tested versions.

Run on the reference server (Nextcloud 35.0.3, Deck 1.19.3) with a throwaway Node script (outside the repo),
only against: two throwaway lists "Spike Test R4 A" / "Spike Test R4 B" (deleted again with
`X-NC-CalDAV-No-Trashbin: 1`, both `204`), a new Deck board "Spike Test" and temporary stacks, cards and a label. A scope guard refused writes outside
those targets. Server URL and credentials are not recorded here.

### E.1 Dead property on a list (check a), verified

**How Forgor uses this** — Request icons by name in the home listing.

- `PROPPATCH` of `{urn:example}list-icon` = `checklist` on the throwaway list: `207`, the
  propstat is `200 OK`.
- `PROPFIND` Depth 0 on the list asking for the property by name: returns `checklist` (200 propstat).
- `PROPFIND` Depth 1 on the calendar home asking for `d:displayname` + `f:list-icon`: **returns the value for
  the list that has it** (`checklist`) and a `404 Not Found` propstat for the list that has none. So one home
  request reads all icons.
- `allprop` does not return it (must be requested by name). Unset property: 404 propstat (as documented).
- The test used a private XML namespace (shown as a placeholder here). Forgor uses `urn:forgor`.

### E.2 MOVE between lists and UID rules (check b), verified

**How Forgor uses this** — Retain the UID and verify placement after transfer.

- `PUT` of a VTODO into list A (`If-None-Match: *`): `201`, ETag `"{etag}"`.
- `MOVE` A/{uid}.ics to B/{uid}.ics with `Destination` and `Overwrite: F`: **`201`**, no body, no `ETag` and
  no `Location` header in the response.
- Afterwards: `PROPFIND getetag` on the new URL = **identical ETag** to before the move; `GET` on the old
  URL `404`; calendar-query on A returns 0 objects, on B 1 object. No ghost copy in the source.
- `PUT` of the same UID into list A (new URL) while it exists in B: **`201`, accepted** (UID uniqueness is per
  calendar, as the source said).
- `PUT` of the same UID under a different file name into the same list B: **`409`** with
  `OCA\DAV\Exception\UidConflict` ("Calendar object with uid already exists in this calendar collection.")
  and a `cal:no-uid-conflict` element. `PUT` to an existing URL with `If-None-Match: *`: `412`.

### E.3 Deck card PUT omission (check c), verified on 1.19.3

**How Forgor uses this** — Test that editing one field preserves the others.

Card first written with title, description `DESC`, order 5, duedate, startdate and done set, then re-PUT with
exactly one key left out of an otherwise complete body (all `200`). Read back with `GET` on the card:

| Omitted key | Result |
|---|---|
| `done` | became `null` (card un-done) |
| `order` | became `0` |
| `duedate` | became `null` |
| `description` | became `""` |
| `startdate` | became `null` |
| `archived` | unchanged |
| none (full body) | nothing changed |

Body with only `title`, `type`, `owner`: `200`, and `description`, `order`, `duedate`, `startdate`, `done` are
all wiped. Without `owner`: `400` (empty message). **Minimal body that preserves everything:**
`{title, type:"plain", owner:<card.owner.uid>, description, order, duedate, startdate, done}` taken from the
freshly read card (`archived` may be sent but is not needed). This matches A.4.3.

### E.4 Card reorder (check d), verified; contradicts the earlier source reading

**How Forgor uses this** — Use the target column even when moving across columns.

Four-card stack t1..t4 (orders 0..3) and a three-card stack u1..u3:
- REST `PUT .../stacks/{S}/cards/{id}/reorder` body `{"order":0}` (no `stackId`), t4 within its stack: `200`,
  response array of the stack's cards (`t4:0 t1:1 t2:2 t3:3`), stack re-read shows the same.
- Same with body `{"order":2,"stackId":<same stack>}`: same behaviour (`t4:0 t2:1 t1:2 t3:3`).
- **URL = source stack, body `stackId` = other stack: `200`, but the card did NOT move** (still in the source
  stack, order unchanged). The body `stackId` is ignored on this route.
- **URL = destination stack, no body `stackId`, card in another stack: `200`, the card moved** to the URL stack
  at the requested order, and the destination was renumbered (`t3:0 u1:1 u2:2 u3:3`); the source kept its gap.
- `order` larger than the stack size: kept (`u1` got order 9, rest `0,2`: gap preserved).
- Body with `stackId` but no `order`: `400`.
- OCS `PUT /ocs/v2.php/apps/deck/api/v1.0/cards/{id}/reorder` body `{"stackId":<dest>,"order":0}`: `200`
  (OCS-wrapped array) and the card **did move** to the destination, which was renumbered.
- Consequence: Forgor must use the destination stack in the REST URL for cross-stack moves (or the OCS route).

### E.5 duedate with offsets (check e), verified; confirms "send UTC"

**How Forgor uses this** — Convert the instant to UTC before sending it.

Cards updated via `PUT` and created via `POST` with these values; all `200`:

| Sent | Read back |
|---|---|
| `2026-03-01T10:00:00+01:00` | `2026-03-01T10:00:00+00:00` (**wrong instant, offset dropped**) |
| `2026-03-01T04:00:00-05:00` | `2026-03-01T04:00:00+00:00` (wrong instant) |
| `2026-03-01T09:00:00Z` | `2026-03-01T09:00:00+00:00` |
| `2026-03-01T09:00:00.000Z` | `2026-03-01T09:00:00+00:00` |
| `2026-03-01T09:00:00+00:00` | `2026-03-01T09:00:00+00:00` |
| `2026-03-01` | `2026-03-01T00:00:00+00:00` |

The PUT/POST response echoes the offset that was sent (`...+01:00`), but a later GET shows `+00:00` with the
unconverted digits, so never trust the write response for the stored value. Always convert to UTC first.

### E.6 Label assigned twice (check f), verified

**How Forgor uses this** — Avoid duplicate assignments even when requests overlap.

`assignLabel` (REST) twice with the same `labelId`: both `200`; the first response still shows `labels: []`
(stale), the card then lists the label **twice** (`[1,1]`). One `removeLabel` removes both; removing a
label that is not assigned also returns `200`. The OCS `POST .../cards/{id}/label/{labelId}` also returns `200`
when repeated. So the guard against duplicates must be client-side (diff `labels` first).

### E.7 MKCALENDAR colour and PROPPATCH (check g), verified

**How Forgor uses this** — Read both colour lengths and write opaque alpha.

- `MKCALENDAR` with `displayname`, `calendar-color` `#FF9500CC`, `calendar-order` 7 and VTODO-only component
  set: `201`; PROPFIND returns the colour **verbatim** (`#FF9500CC`, 8 digits) and order `7`.
- `PROPPATCH` of `displayname`, `calendar-color` (`#34C759`) and `calendar-order` (3) in one request: `207`,
  one `200 OK` propstat; read back changed. A later `PROPPATCH` with `#12345678` is also stored verbatim.

### E.8 Comments via OCS (check h), verified

**How Forgor uses this** — Refresh comments independently of board validators.

All with `?format=json` and `Accept: application/json`; envelope `{"ocs":{"meta":{"status":"ok","statuscode":200,
"message":"OK"},"data":...}}`.
- Create `POST .../cards/{cardId}/comments` `{"message":"R4 first","parentId":0}`: `200`, `data` =
  `{id, objectId (card id), message, actorId, actorType:"users", actorDisplayName, creationDateTime
  ("2026-12-15T22:50:57+00:00"), mentions:[]}`.
- Edit `PUT .../comments/{id}` `{"message":"..."}`: `200`, same object shape with the new message; **same
  `creationDateTime`, no edited marker**.
- List: `data` is an array of the same objects.
- Reply (`parentId` = existing id): `200`, object plus `replyTo` (the parent object, no deeper nesting).
- Delete: `200` with `data: []`; deleting again or editing a deleted comment: **`404`** with
  `meta.status:"failure"`, `message:"No comment found."`, `data: []`.
- The card's `commentsCount` was `0` after both comments were deleted.

### E.9 Test cleanup

**How Forgor uses this** — Reuse a dedicated test board to limit soft-deleted data.

- List "Spike Test" (untouched). Both R4 lists permanently deleted.
- Deck board "Spike Test" (with its 4 default labels; no stacks). R4's four stacks, all cards and
  the test label were deleted via the API; Deck keeps stacks/cards as soft-deleted rows until its cron purges them.

---

## Part F. Login Flow v2 and the app password

**How Forgor uses this** — Sign in without ever seeing the main password; keep only the app password.

Docs: <https://docs.nextcloud.com/server/latest/developer_manual/client_apis/LoginFlow/> **[docs, live]**.

1. `POST https://cloud.example.com/index.php/login/v2` (with the app's `User-Agent`) returns
   `{login, poll: {token, endpoint}}`.
2. Open `login` in the browser (`expo-web-browser`, an in-app Safari view). The user signs in and grants access there.
3. Poll `POST <endpoint>` with `token=<token>`: **`404` until access is granted**, then `200`
   `{server, loginName, appPassword}`. The token expires after 20 minutes. Stop polling when the sheet is cancelled.
   The `200` comes only once: a request that is aborted at that moment loses the app password, so Android
   (`browserLogin.android.ts`) never aborts one, and revokes an app password that arrives after Cancel. iOS aborts it when
   the user closes the browser, which can leave an unused app password on the server.

- **Use the server the user typed**, not the `server` field of the poll answer.
- Android checks the `login` and `poll.endpoint` of the answer (`usable` in `browserLogin.android.ts`); iOS takes them as they are:
  - `http://` with the typed host (a proxy ends TLS and the server doesn't know): the typed address with the answered path and query.
  - `https://` with another host (`overwritehost`, a second name): taken as it is.
  - `http://` with another host, or any other scheme: refused.
- If step 1 itself was redirected to another host, Android names that host and asks the user to enter it: list sync refuses redirects.
- While polling, Android treats `408`, `429` and `5xx` like a lost connection and asks again.
- The `User-Agent` of step 1 becomes the app password's name in the user's security settings
  (`Forgor (iOS)` or `Forgor (Android)`, `APP_USER_AGENT` in `src/data/config.ts`).
- Sign-out deletes the app password: `DELETE https://cloud.example.com/ocs/v2.php/core/apppassword` with
  `OCS-APIRequest: true` (a `401` means it is already gone), then the Keychain entry is removed.
