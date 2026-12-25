# Conflicts

What Forgor does when the same item changed here (offline, or before a sync) and in the cloud (the web app, another device) since the stored base. Code comments cite the cases as `#N` and the decisions as "decision N" (conflicts.md); the numbers are stable. How the merge and the editor work is in [Behaviour rules](behaviour-rules.md#sync-and-conflicts) and [Architecture](architecture.md#conflicts); the text and field merges are in [the model contract](../src/model/CONTRACT.md).

The data is edited mostly by one person, so auto-merge leans aggressive: ordering, tags and replayed bulk actions never ask. The editor says "changed in the cloud" without naming who changed it.

## Conflict catalogue

"Auto" merges without asking. "Editor" records a conflict of the named kind, with its choices; the first choice is "mine". A clash in a text field, or in two or more fields of one reminder, is not asked about either: both versions are kept (decision 13).

### Reminder fields

| # | Case | Result |
| --- | --- | --- |
| 1 | Different fields changed | Auto, per field |
| 2 | Same field, same new value (also the same instant in another time-zone form) | Auto |
| 3 | Title changed on both sides | Auto, word by word; when the same words changed both ways or words were added at the same spot, both are kept, yours as a copy titled "… (copy)" (decision 13) |
| 4 | Notes changed on both sides | Auto, line by line; when the same lines changed both ways or lines were added at the same spot, both are kept, yours as a copy titled "… (copy)" (decision 13) |
| 5 | Due, start and repeat as one unit, changed on both sides | Editor `fields` (scalar, "Date and Repeat") |
| 6 | Completed on one side, reopened on the other | Auto (a boolean cannot diverge three-way); both completed keeps the cloud's `completedAt` |
| 7 | Recurring task, both sides advanced the same occurrence | Auto (equal) |
| 8 | Recurring task completed on one side, rule or dates changed on the other | Editor `fields` (the schedule unit) |
| 9 | Tags | Auto, set merge |
| 10 | URL changed on both sides | Editor `fields` (scalar) |
| 11 | Parent changed to different parents | Editor `fields` (scalar) |
| 12 | Order among siblings | Auto, local wins if changed |
| 13 | Properties Forgor doesn't edit | Auto, cloud |
| 51 | Two or more fields clash on one reminder (any of #5, #8, #10, #11 or a text clash together) | Auto: both kept, yours as a copy titled "… (copy)" (decision 13). One scalar field alone stays Editor `fields`. #20 does not count: the structural check records it on its own, so it is always asked in the editor |

### Reminder existence and structure

| # | Case | Result |
| --- | --- | --- |
| 14 | Edited here, deleted in the cloud | Editor `editedDeleted`: Restore with My Edits / Accept Deletion |
| 15 | Deleted here, edited in the cloud | Editor `deletedEdited`: Delete Anyway / Keep Cloud Version. Auto delete if the cloud only changed order, stamps or unknown properties |
| 16 | Deleted on both sides | Auto |
| 17 | Created or moved here under a parent the cloud deleted | Auto: it becomes a top-level task (its own subtasks stay under it) and is sent |
| 18 | Deleted here, cloud added children | Editor `deletedEdited`, listing the new children |
| 19 | Parent completed here, cloud added an open child | Auto, the child stays as the cloud has it |
| 20 | Each side made one of A and B the child of the other | Editor `fields` on the local task's parent |
| 21 | Moved to another list here, edited in the cloud | Auto: field merge, then MOVE |
| 22 | Moved to different lists on each side, or moved here and deleted in the cloud | Editor `moveClash` / `editedDeleted` |
| 23 | Moved here while the cloud added or removed subtasks | Auto, the current subtree moves |
| 24 | Clear Completed or smart-result delete here, cloud reopened the task or added an open child | Auto skip, with a notice |
| 25 | Tag renamed or deleted everywhere | Auto, applied to the items it covered when confirmed, as set merges |

#21–#23 and #37: a move is a field of the row's state (a reminder's list, a card's column), merged like the other fields and sent by the next pass; nothing is locked while it waits (decision 9 is withdrawn). #22 and #37 remain `moveClash`: the choice decides only the location (Keep in takes the cloud's list, parent and place; every other field keeps the merge, local edits included), and a field both sides changed then asks in its own `fields` conflict before anything of it is sent. For a reminder (#22) the fields both sides changed, in the task and in each subtask that ends with it, are decided as in any merge: a complex clash keeps both versions (decision 13), a single field asks in that row's own `fields` conflict. A subtask held on another conflict keeps that hold, and its folded fields are decided once that conflict is resolved. A newer cloud copy read before the choice is folded in the same way, not merged: the clash keeps the value both sides changed from and takes the cloud's newer value, so nothing is copied, held or overwritten before the move is chosen. A card (#37) is folded the same way; after the choice a complex clash keeps both versions, the copy at the end of the column the card ends in, and a single field asks in the card's own `fields` conflict.

#38: a card's move is sent at its index among the cloud's cards of the target, after its nearest card here that the cloud has there (first or last when it is so here). The cards a local move renumbered, whose order among the others didn't change, are never sent: they take the cloud's order once the moves into their column landed. A new order alone never asks: where the cloud moved such a card to another column, the cloud's column stands.

### Lists

| # | Case | Result |
| --- | --- | --- |
| 26 | Name, colour or icon changed on both sides | Editor `fields` (scalar) |
| 27 | List order | Auto, local wins if changed |
| 28 | Deleted in the cloud with pending local work | Editor `containerGone`: Keep on This iPhone / Recreate List / Discard (Copy). Keep on This iPhone makes it a device list with every local change |
| 29 | Deleted here, cloud added or changed tasks | Editor `containerDeleteChanged`: Delete Anyway / Keep List |
| 30 | List became read-only (or the server refused its writes or its create) | Editor `readOnly`: Keep on This iPhone / Discard (Copy); refused writes and a refused create also Try Again. Keep on This iPhone for a list the server still has intentionally leaves two lists: the device copy holding my changes, and the server's shared list |
| 31 | Created here with the same name as a list created in the cloud | Auto, both kept |

### Deck cards

| # | Case | Result |
| --- | --- | --- |
| 32 | Title or description changed on both sides | Text merge, as #3 and #4 |
| 33 | Due date changed on both sides | Editor `fields` (scalar) |
| 34 | Done on one side, undone on the other | Auto (as #6) |
| 35 | Tags (labels) | Auto, set merge by id |
| 36 | Tag assigned here, tag deleted in the cloud | Editor `labelGone`: Recreate Tag / Drop It |
| 37 | Moved to different columns on each side | Editor `moveClash`: Move to (mine) / Keep in (the cloud's). The column is a field of the card's state (see #21–#23) |
| 38 | Order within a column | Auto, local order |
| 39 | Edited here, archived in the cloud | Editor `editedDeleted`: Unarchive and Apply / Keep Archived |
| 40 | Edited here, deleted in the cloud; or deleted here, edited in the cloud | Editor `editedDeleted`: Restore with My Edits (a new card, call 3) / Accept Deletion; or `deletedEdited`: Delete Anyway / Keep Cloud Version |
| 41 | Created or moved here into a column or board the cloud deleted | Editor `containerGone`: Recreate Column / Discard |
| 42 | Fields Forgor doesn't edit (start date, assignees, attachments, colour) | Auto, cloud |

### Columns, tags, boards, comments

| # | Case | Result |
| --- | --- | --- |
| 43 | Column renamed on both sides | Editor `fields`. Column order: Auto |
| 44 | Column deleted on one side, cards added or moved into it on the other | Editor `containerGone` / `containerDeleteChanged`: Delete Anyway / Keep Column |
| 45 | Tag created or renamed here to a name the cloud already has | Auto, merged into that tag |
| 46 | Tag name or colour changed on both sides | Editor `fields` |
| 47 | Board name or colour on both sides; board archived or deleted on one side with pending changes on the other | Editor `fields` / `containerGone`: Discard / `containerDeleteChanged`: Delete (or Archive) Anyway / Keep Board |
| 48 | Lost edit or manage rights on a board (also a refused board create) | Editor `readOnly`: Try Again / Discard (Copy) |
| 49 | Own comment edited on two devices, or edited here and deleted elsewhere | Editor `fields` (text) / `editedDeleted`: Post as New Comment / Discard |
| 50 | New comment on a card deleted in the cloud | Editor `containerGone`: Discard (Copy) |

Local-only data (groups, smart lists, view preferences) never conflicts.

## Decisions

Numbered 8 to 13 as the code cites them.

8. **Uncertain Deck creates (card, column, tag, board).** A create is stamped (`sent`: when, and the ids its container had) and stored before its POST. After a transport failure, or a restart while it was out, it re-lists the container (the stack for a card, the board for a column or tag, the board list for a board). An item not known before, not taken by another create, with the same title (and the same colour for tags and boards) and made no earlier than the stamp less 15 minutes (the stamp is device time, `lastModified` server time) is **adopted**: the temporary id maps to it. Without a match the POST did not commit and is sent again. HTTP refusals follow decision 10. Comments keep their own rule: one that may have been posted is refused ("may already be posted"), never resent on its own.
9. **Queued moves between lists.** *Withdrawn:* rows are never locked. A move is a field of the row's state (#21–#23): the subtree shows in the target at once and stays editable, and its later edits go out after the MOVE.
10. **Non-offline failures** are handled alike for every backend, as the sync engine's outcomes (`backends/outcome.ts`). Transient failures (5xx other than Deck's readable refusals, 429, timeouts) keep the change, count an attempt and retry with the scheduler's backoff. Permanent refusals (400, 403 for a present item, Deck's readable 500s such as "This board is archived.", and a transient failure on the fifth attempt) **refuse** the change: it waits for the user in a `readOnly` conflict (#30, #48) with Try Again and Discard. Discard rolls back the change. A 403 or 404 for a missing item goes through the existence cases. Offline and sign-in failures never count an attempt.
11. **Board caching.** A full sync (launch, foreground after at least 5 minutes, Home's pull-to-refresh) reads the board list and fetches the stacks of every board whose `lastModified` differs from its cache, so every non-archived board works offline, in tag views and tag edits too. The cost stays one stack request per changed board. The caches of boards no longer listed go, unless queued work still needs them; unsent comment drafts stay.
12. **Editing held items.** Items held on a conflict stay editable. A conflict stores `base` and `cloud`; its "mine" side is always read from the current local state, so later edits show up in the editor and are what Keep Mine applies. A new edit never resolves a conflict by itself. In a board queue a held op holds later ops on the same card, ops that delete or archive that card's column, the deletion of a tag the card carries, and board archive or delete. Ops on other cards keep running.
13. **Complex conflicts keep both versions.** A conflict is complex when a text field clashes (title, notes) or two or more fields clash on one reminder (`needsCopy`). Nothing is asked. The original keeps its identity (uid, subtasks) and takes the cloud's value for every clashing field; the fields that merge on their own still merge. My version is a new item titled "<title> (copy)" (`copyTitle`; "Untitled (copy)" for an empty title). A notice says: `"<named>" changed here and in the cloud in ways that can’t be merged. Yours is now "<copy title>".` The editor does not list it. Lists are never copied.
    - **Reminders.** The copy is an ordinary new reminder built from the parsed fields, so properties Forgor doesn't edit (`PRIORITY`, alarms, `X-` properties, a date's `TZID`) are not carried to it, nor are the original's created and modified stamps. It keeps the recurrence and has no subtasks: they stay with the original. It sits right after the original. When a neighbouring reminder is held, has a refused change, or has a MOVE that may have landed (`remote.moving`), no sibling is renumbered and the copy takes the original's sort order + 1. When my parent differs from the original's (the copy is mine whole, so a cloud-only re-parent of the original does this too), the copy goes to the end under my parent. It never goes under a reminder whose MOVE may have landed: it goes under the original's parent instead, or the nearest one that stays. The fields a `moveClash` (#22) folds in are not decided before the move is chosen: the choice decides them for the task and its subtasks where they end, so a copy lands in the list the task stays in, right after its original (the parent link is part of the location and never counts towards a copy). Such a copy is built from the row as merged, so it also carries the cloud's changes to fields I didn't touch. Until then those rows are not sent. The notice shows at most once: it waits with that list's notices, so it appears only on that list's screen and is lost if the app restarts first. The copy itself stays.
    - **Once.** The copy is written in the same store transaction that rewrites the original, so a crash keeps both or neither, and nothing is sent before that transaction is stored. Once applied the merge no longer clashes, so merging the reminder again makes no second copy. The copy is sent like any create: its claimed address and payload are stored first (`uncertain`), and a create whose answer was lost is adopted, not sent twice.
    - **Without a conflict center** (`planMerge` with `recordable: false`) nothing changes: the server wins with the existing notice.

## Calls made without the owner

To be reviewed with the owner.

1. Booleans (done or completed) never conflict. Only the recurring schedule can.
2. Local sort order always wins, and tag sets always merge.
3. Restoring a card deleted in the cloud creates a new card. It does not undelete through PUT, which is undocumented behaviour.
4. Deletes go ahead without asking when the cloud only changed order, stamps or unknown properties.
5. The conflict editor is a sheet, not a route, and opens only when no field or sheet is active.
6. The cleanup refactors happened before the sync work, on the same branch.
7. The Clear and smart-result delete recheck skips tasks reopened in the cloud automatically, with a notice.
