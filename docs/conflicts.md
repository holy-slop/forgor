# Conflicts

What Forgor does when the same item changed here (offline, or before a sync) and in the cloud (the web app, another device) since the stored base. Code comments cite the cases as `#N` and the decisions as "decision N" (conflicts.md); the numbers are stable. How the merge and the editor work is in [Behaviour rules](behaviour-rules.md#sync-and-conflicts) and [Architecture](architecture.md#conflicts); the text and field merges are in [the model contract](../src/model/CONTRACT.md).

The data is edited mostly by one person, so auto-merge leans aggressive: ordering, tags and replayed bulk actions never ask. The editor says "changed in the cloud" without naming who changed it.

## Conflict catalogue

"Auto" merges without asking. "Editor" records a conflict of the named kind, with its choices; the first choice is "mine".

### Reminder fields

| # | Case | Result |
| --- | --- | --- |
| 1 | Different fields changed | Auto, per field |
| 2 | Same field, same new value (also the same instant in another time-zone form) | Auto |
| 3 | Title changed on both sides | Auto unless the same words changed both ways or words were added at the same spot; then Editor `fields` (text) |
| 4 | Notes changed on both sides | Auto unless the same lines changed both ways or lines were added at the same spot; then Editor `fields` (text) |
| 5 | Due, start and repeat as one unit, changed on both sides | Editor `fields` (scalar, "Date and Repeat") |
| 6 | Completed on one side, reopened on the other | Auto (a boolean cannot diverge three-way); both completed keeps the cloud's `completedAt` |
| 7 | Recurring task, both sides advanced the same occurrence | Auto (equal) |
| 8 | Recurring task completed on one side, rule or dates changed on the other | Editor `fields` (the schedule unit) |
| 9 | Tags | Auto, set merge |
| 10 | URL changed on both sides | Editor `fields` (scalar) |
| 11 | Parent changed to different parents | Editor `fields` (scalar) |
| 12 | Order among siblings | Auto, local wins if changed |
| 13 | Properties Forgor doesn't edit | Auto, cloud |

### Reminder existence and structure

| # | Case | Result |
| --- | --- | --- |
| 14 | Edited here, deleted in the cloud | Editor `editedDeleted`: Restore with My Edits / Accept Deletion |
| 15 | Deleted here, edited in the cloud | Editor `deletedEdited`: Delete Anyway / Keep Cloud Version. Auto delete if the cloud only changed order, stamps or unknown properties |
| 16 | Deleted on both sides | Auto |
| 17 | Created or moved here under a parent the cloud deleted | Editor `orphan`: Restore Parent / Make Top-Level / Discard |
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
| --- | --- | --- |
| 26 | Name, colour or icon changed on both sides | Editor `fields` (scalar) |
| 27 | List order | Auto, local wins if changed |
| 28 | Deleted in the cloud with pending local work | Editor `containerGone`: Recreate List / Discard (Copy) |
| 29 | Deleted here, cloud added or changed tasks | Editor `containerDeleteChanged`: Delete Anyway / Keep List |
| 30 | List became read-only (or the server refused its writes or its create) | Editor `readOnly`: Discard (Copy); a refused create also Try Again |
| 31 | Created here with the same name as a list created in the cloud | Auto, both kept |

### Deck cards

| # | Case | Result |
| --- | --- | --- |
| 32 | Title or description changed on both sides | Text merge, as #3 and #4 |
| 33 | Due date changed on both sides | Editor `fields` (scalar) |
| 34 | Done on one side, undone on the other | Auto (as #6) |
| 35 | Tags (labels) | Auto, set merge by id |
| 36 | Tag assigned here, tag deleted in the cloud | Editor `labelGone`: Recreate Tag / Drop It |
| 37 | Moved to different columns on each side | Editor `moveClash`: Move to (mine) / Keep in (the cloud's) |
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

Numbered 8 to 12 as the code cites them.

8. **Uncertain Deck creates (card, column, tag, board).** A create is stamped (`sent`: when, and the ids its container had) and stored before its POST. After a transport failure, or a restart while it was out, it re-lists the container (the stack for a card, the board for a column or tag, the board list for a board). An item not known before, not taken by another create, with the same title (and the same colour for tags and boards) and made no earlier than the stamp less 15 minutes (the stamp is device time, `lastModified` server time) is **adopted**: the temporary id maps to it. Without a match the POST did not commit and is sent again. HTTP refusals follow decision 10. Comments keep their own rule: one that may have been posted is refused ("may already be posted"), never resent on its own.
9. **Queued moves between lists.** An offline move shows the subtree at the end of the target, dimmed and marked "Moving". The moved subtree is **locked**: edits, deletes and completion on it are refused with "This reminder is still moving. You can edit it once it has synced." Both lists otherwise stay editable. Moving a queued subtree again updates the queued record's target; moving it back to its source cancels the record. `moveTask` resolves at once with `placement: 'queued'`, and Move Results shows a queued move as pending, not as failed.
10. **Non-offline Deck failures** follow the task rules. Transient failures (5xx other than Deck's readable refusals, 429, timeouts) keep the op and retry with the scheduler's backoff. Permanent refusals (400, 403 for a present item, Deck's readable 500s such as "This board is archived.", and transient failures after 5 attempts) **refuse** the op: the board snapshot lists it in `refused`, and the board screen offers Retry and Discard as task lists do. Discard rolls back the optimistic change. A 403 or 404 for a missing item goes through the existence cases.
11. **Board caching.** A full sync (launch, foreground after at least 5 minutes, Home's pull-to-refresh) reads the board list and fetches the stacks of every board whose `lastModified` differs from its cache, so every non-archived board works offline, in tag views and tag edits too. The cost stays one stack request per changed board. The caches of boards no longer listed go, unless queued work still needs them; unsent comment drafts stay.
12. **Editing held items.** Items held on a conflict stay editable. A conflict stores `base` and `cloud`; its "mine" side is always read from the current local state, so later edits show up in the editor and are what Keep Mine applies. A new edit never resolves a conflict by itself. In a board queue a held op holds later ops on the same card, ops that delete or archive that card's column, the deletion of a tag the card carries, and board archive or delete. Ops on other cards keep running.

## Calls made without the owner

To be reviewed with the owner.

1. Booleans (done or completed) never conflict. Only the recurring schedule can.
2. Local sort order always wins, and tag sets always merge.
3. Restoring a card deleted in the cloud creates a new card. It does not undelete through PUT, which is undocumented behaviour.
4. Deletes go ahead without asking when the cloud only changed order, stamps or unknown properties.
5. The conflict editor is a sheet, not a route, and opens only when no field or sheet is active.
6. The cleanup refactors happened before the sync work, on the same branch.
7. The Clear and smart-result delete recheck skips tasks reopened in the cloud automatically, with a notice.
