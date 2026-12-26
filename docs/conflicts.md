# Conflicts

What Forgor does when the same item changed here (offline, or before a sync) and in the cloud (the web app, another device) since the stored base. Code comments cite the cases as `#N` and the decisions as "decision N" (conflicts.md); the numbers are stable. How the merge and the editor work is in [Behaviour rules](behaviour-rules.md#sync-and-conflicts) and [Architecture](architecture.md#conflicts); the text and field merges are in [the model contract](../src/model/CONTRACT.md).

The data is edited mostly by one person, so auto-merge leans aggressive: ordering, tags and replayed bulk actions never ask. The editor says "changed in the cloud" without naming who changed it.

## Conflict catalogue

"Auto" merges without asking. "Editor" records a conflict of the named kind, with its choices; the first choice is "mine". A clash in a text field, or in two or more fields of one reminder or card, is not asked about either: both versions are kept (decision 13).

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
| 51 | Two or more fields clash on one reminder or card (any of #5, #8, #10, #11, #33 or a text clash together) | Auto: both kept, yours as a copy titled "… (copy)" (decision 13). One scalar field alone stays Editor `fields`. #20 does not count: the structural check records it on its own, so it is always asked in the editor |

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

#38: a card's move is sent at its index among the cloud's cards of the target, after its nearest card here that the cloud has there (first or last when it is so here). The cards a local move renumbered, whose order among the others didn't change, are never sent: they take the cloud's order once the moves into their column landed. Ordering never asks: where the cloud moved a card to another column and the local change only reordered it, the cloud's move wins.

### Lists

| # | Case | Result |
| --- | --- | --- |
| 26 | Name, colour or icon changed on both sides | Editor `fields` (scalar) |
| 27 | List order | Auto, local wins if changed |
| 28 | Deleted in the cloud with pending local work | Editor `containerGone`: Keep on This iPhone / Recreate List / Discard (Copy). Keep on This iPhone makes it a device list with every local change |
| 29 | Deleted here, cloud added or changed tasks | Editor `containerDeleteChanged`: Delete Anyway / Keep List |
| 30 | List became read-only (or the server refused its writes or its create) | Editor `readOnly`: Keep on This iPhone / Discard (Copy); refused writes Keep on This iPhone / Try Again / Discard My Change (the typed values stay until then, decision 10), a refused create Keep on This iPhone / Try Again / Discard. Keep on This iPhone for a list the server still has intentionally leaves two lists: the device copy holding my changes, and the server's shared list. A refused list delete stays deleted here on the `readOnly` conflict with Try Again / Discard My Change only (Discard brings the list back). A list delete waits for the moves out of it, a held or refused one included (its own conflict, or the target list's `readOnly`, lets the move and then the delete go); a move to the device or another backend never holds it |
| 31 | Created here with the same name as a list created in the cloud | Auto, both kept |
| 54 | A list or board kept on this iPhone at sign-out (Keep on This iPhone) when the same account signs in again (the server address matched with its scheme and host in any case and without a trailing slash; the login name exactly) | Auto, re-linked: the kept list or board, and each kept reminder, column, tag, card and comment in it, takes its server copy back and merges against the base remembered at sign-out (`formerRemote`), so #1–#53 apply as if the account had never left and nothing is duplicated. A create sent before sign-out that may have landed keeps its stamp (decision 8) and is adopted, not sent again. Items made while signed out are sent as new; a kept reminder moved to a device list leaves its server copy behind as a delete. A kept list the server now lists read-only, or a kept board whose listed rights would discard its local changes (#48), is not re-linked when it has local changes (anything that differs from the remembered base, or was made while signed out): it stays a device item with them, and the server's copy comes in as its own item beside it (two copies, as with #30's Keep on This iPhone). Without local changes it re-links as usual. A kept list or board the server no longer has stays a device item. Another account, or a demo server against a Nextcloud account, never re-links. A demo server re-links only to the same seeded instance (account `demo:<instance>`, kept across restarts): Disconnect clears it, so Use Demo Server afterwards seeds a new one, nothing kept re-links, and its sample lists and boards come in beside the kept ones. Deletes made while signed out are not remembered, so such an item comes back from the server |
| 55 | A list or board moved from the account to this iPhone (Location: On This iPhone) while the cloud changed it | Editor `containerDeleteChanged` (reason `relocating`): Delete Anyway / Keep It on <account>. The move is recorded at once and waits like any change while offline. Every pass reads the moving list or board (a board, until its first pull and after Delete Anyway, with every card's comments, since comments don't move its token) and merges it as usual (#1–#53; a held or folded reminder, and a list's moves out, are settled first); it goes only in a pass whose read went through, Delete Anyway included. Right before the delete the account is listed again: if the list's token, name, colour or icon (a board's token, title or colour) changed since the first pull, it asks. Otherwise the server copy is deleted and the item stays here as Keep on This iPhone keeps it: every local change, `origin` kept, other people's comments read-only. Until it is gone nothing of it is sent, so its local changes stay on this iPhone. Delete Anyway deletes it with the cloud's changes merged here first; Keep It clears the move and sends what waited. A list or board the cloud deleted meanwhile just stays here; one deleted here meanwhile is deleted, also while its server delete is out; one moved back to the account while its server delete was out is created there again. A refused delete (or the fifth failed one) asks on the item's `readOnly` (reason `refused`): Keep on This iPhone (a device copy; the server's copy stays and comes back as its own item, as with #30) / Try Again / Discard My Change (the move ends and what waited is sent). Moving it back before the pass cancels the move. A reminder moved to a device list, to another account's list, or into a list on its way here leaves its server copy behind as a delete; a restored reminder whose list the account no longer has is sent as new (never purged as #23). Moving a device list or board to the account creates it with everything in it, a board's comments posted in order. Known gaps: a server without tokens is checked on the name, colour and icon only, and a comment added in the cloud after the first pull (while the move waits on a conflict) isn't noticed |

### Deck cards

| # | Case | Result |
| --- | --- | --- |
| 32 | Title or description changed on both sides | Text merge, as #3 and #4; where it clashes, Auto: both kept, yours as a copy titled "… (copy)" (decision 13) |
| 33 | Due date changed on both sides | Editor `fields` (scalar) |
| 34 | Done on one side, undone on the other | Auto (as #6) |
| 35 | Tags (labels) | Auto, set merge by id |
| 36 | Tag assigned here, tag deleted in the cloud | Auto: the tag, gone from the board, is dropped from the edit; the rest of the edit goes out |
| 37 | Moved to different columns on each side | Editor `moveClash`: Move to (mine) / Keep in (the cloud's). The column is a field of the card's state (see #21–#23) |
| 38 | Order within a column | Auto, local order; a cloud move to another column wins over a local reorder (see the #38 note above) |
| 39 | Edited here, archived in the cloud (also with only an unsaved draft here) | Editor `editedDeleted`: Unarchive and Apply / Keep Archived |
| 40 | Edited here (also with only an unsaved draft), deleted in the cloud; or deleted here, edited in the cloud | Editor `editedDeleted`: Restore with My Edits (a new card, call 3) / Accept Deletion; or `deletedEdited`: Delete Anyway / Keep Cloud Version |
| 41 | Created or moved here into a column or board the cloud deleted | Editor `containerGone`: Recreate Column / Discard |
| 42 | Fields Forgor doesn't edit (start date, assignees, attachments, colour) | Auto, cloud |

#39, #40: a card gone or archived in the cloud asks while it still has an unsaved draft (a description or comment typed and not saved), even with no change to send. On a board without edit rights the only choice is Accept Deletion, and the draft text is shown so it can be copied.

### Columns, tags, boards, comments

| # | Case | Result |
| --- | --- | --- |
| 43 | Column renamed on both sides | Editor `fields`. Column order: Auto |
| 44 | Column deleted on one side, cards added or moved into it on the other | Editor `containerGone` / `containerDeleteChanged`: Delete Anyway / Keep Column. A card moved here into a column then deleted here is deleted on its own first, where the cloud has it; the column's delete takes only the cards the cloud has in it |
| 45 | Tag created or renamed here to a name the cloud already has | Auto, merged into that tag |
| 46 | Tag name or colour changed on both sides | Editor `fields` |
| 47 | Board name or colour on both sides; board archived or deleted on one side with pending changes on the other | Editor `fields` / `containerGone`: Keep on This iPhone / Discard / `containerDeleteChanged`: Delete (or Archive) Anyway / Keep Board. Keep on This iPhone makes it a device board with every local change. A board archive here waits until the board's pending card changes and comments are sent, and while a card or comment change the server refused waits on the board's `readOnly` conflict (Try Again / Discard My Change; Discard My Change then lets the archive go); a board delete does not wait. A refused archive or delete stays here on the board's `readOnly` conflict: Try Again sends it again, Discard My Change brings the board back |
| 48 | Lost edit or manage rights on a board | Auto, silent: the unsent changes the board no longer allows are discarded (rolled back) when the board listing shows it. Without edit rights that is every card change (rolled back to the base; unsent creates go, deletes are restored) and the comments added, edited or deleted here, while the composer's unsent text stays; without manage rights it is the column, tag and board changes, and card edits and comments still go out. A card new in a discarded new column moves to the end of the first column the cloud has and is created there; only when the board has no column left does it go, with a notice on the board naming it. No conflict is recorded. A board create the server refused: Editor `readOnly`: Keep on This iPhone / Try Again / Discard. A refused change of the board or its columns, tags, cards or comments: Editor `readOnly`: Try Again / Discard My Change (decision 10) |
| 49 | Own comment edited on two devices, or edited here and deleted elsewhere | Edited on both: auto unless the words clash; then both kept, yours posted as a new comment (decision 13). Edited here and deleted elsewhere: Editor `editedDeleted`: Post as New Comment / Discard |
| 50 | New comment on a card deleted in the cloud | Editor `containerGone`: Discard (Copy) |
| 52 | Column renamed here, deleted in the cloud | Editor `editedDeleted`: Recreate Column / Accept Deletion |
| 53 | Tag renamed or recoloured here, deleted in the cloud | Editor `editedDeleted`: Recreate Tag / Accept Deletion |

Comments (#49, #50): only my own comments can be edited or deleted. A new comment is stamped before its POST and posted once: a POST that fails for any reason but sign-in, or a stamp found at launch (the app stopped while it was out), makes it refused, with the warning `This comment may already be posted.` (for a stamp found at launch: `Couldn't add a comment. This comment may already be posted. Sending it was interrupted.`). It is never resent on its own; Try Again posts it exactly once. A refused new comment that is discarded goes back into its card's composer when that is empty.

Local-only data (groups, smart lists, view preferences) never conflicts.

## Decisions

Numbered 8 to 13 as the code cites them.

8. **Uncertain Deck creates (card, column, tag, board).** A create is stamped (`sent`: when, and the ids its container had) and stored before its POST. After a transport failure, or a restart while it was out, it re-lists the container (the stack for a card, the board for a column or tag, the board list for a board). An item not known before, not taken by another create, with the same title (and the same colour for tags and boards; a card or column matches the title it was sent with or its current one, and a card the column it was sent to or its current one, so a rename or move before the next pass still adopts it) and made no earlier than the stamp less 15 minutes (the stamp is device time, `lastModified` server time) is **adopted**: the temporary id maps to it. Without a match the POST did not commit and is sent again. HTTP refusals follow decision 10. Comments keep their own rule: one that may have been posted is refused ("may already be posted"), never resent on its own.
9. **Queued moves between lists.** *Withdrawn:* rows are never locked. A move is a field of the row's state (#21–#23): the subtree shows in the target at once and stays editable, and its later edits go out after the MOVE.
10. **Non-offline failures** are handled alike for every backend, as the sync engine's outcomes (`backends/outcome.ts`). Transient failures (5xx other than Deck's readable refusals, 429, timeouts) keep the change, count an attempt and retry with the scheduler's backoff. Permanent refusals (400, 403 for a present item, Deck's readable 500s such as "This board is archived.", and a transient failure on the fifth attempt) **refuse** the change: it stays on the device as typed, is not sent again on its own, and waits for the user in its list's or board's `readOnly` conflict (reason `refused`, #30, #48). **Try Again** clears the refusal and its attempts, so the next pass sends the typed value; **Discard My Change** rolls the refused fields back to the base (a refused delete brings the item back). A refused create offers **Discard**, which removes it. A failed content check before a list or board removal counts an attempt too, so it ends refused instead of stalling. A 403 or 404 for a missing item goes through the existence cases. Offline and sign-in failures never count an attempt.
11. **Boards in the store.** Every pass reads the board listing and then reads the columns, tags and cards of every listed board whose `lastModified` differs from the one its contents were read at, or that has changes to send. So after a full pass every non-archived board's contents are in the store, and every board works offline, in tag views and tag edits too. The cost stays one stack request per changed board. A board no longer listed leaves the device unless it has pending work (#47); unsent comment drafts stay with their cards. A server without the Deck app answers the board listing with 404: it has no boards, and the boards step skips quietly.
12. **Editing held items.** Items held on a conflict stay editable. A conflict stores `base` and `cloud`; its "mine" side is always read from the current local state, so later edits show up in the editor and are what Keep Mine applies. A new edit never resolves a conflict by itself. A `fields` conflict that a newer cloud copy made moot (the cloud now has mine on every clashing field, and the cloud side changed since it was recorded) is released with its hold, for reminders, cards, columns and tags: the conflict went away rather than being resolved by an edit, so this rule doesn't keep it (typing the cloud's value never ends one). The merged row then syncs as usual. On a board a held card holds the delete of its column, the deletion of a tag it carries, and the board's archive or delete; the other cards keep syncing.
13. **Complex conflicts keep both versions.** A conflict is complex when a text field clashes (title, notes, description) or two or more fields clash on one reminder or card (`needsCopy`). Nothing is asked. The original keeps its identity (uid or card id, subtasks, comments, attachments) and takes the cloud's value for every clashing field; the fields that merge on their own still merge. My version is a new item titled "<title> (copy)" (`copyTitle`; "Untitled (copy)" for an empty title). A notice says: `"<named>" changed here and in the cloud in ways that can’t be merged. Yours is now "<copy title>".` The editor does not list it. Lists, columns, boards and tags are never copied.
    - **Reminders.** The copy is an ordinary new reminder built from the parsed fields, so properties Forgor doesn't edit (`PRIORITY`, alarms, `X-` properties, a date's `TZID`) are not carried to it, nor are the original's created and modified stamps. It keeps the recurrence and has no subtasks: they stay with the original. It sits right after the original. When a neighbouring reminder is held, has a refused change, or has a MOVE that may have landed (`remote.moving`), no sibling is renumbered and the copy takes the original's sort order + 1. When my parent differs from the original's (the copy is mine whole, so a cloud-only re-parent of the original does this too), the copy goes to the end under my parent. It never goes under a reminder whose MOVE may have landed: it goes under the original's parent instead, or the nearest one that stays. The fields a `moveClash` (#22) folds in are not decided before the move is chosen: the choice decides them for the task and its subtasks where they end, so a copy lands in the list the task stays in, right after its original (the parent link is part of the location and never counts towards a copy). Such a copy is built from the row as merged, so it also carries the cloud's changes to fields I didn't touch. Until then those rows are not sent. The notice shows at most once: it waits with that list's notices, so it appears only on that list's screen and is lost if the app restarts first. The copy itself stays.
    - **Cards.** The original keeps the cloud's values for the clashing fields; the rest still merge. My version becomes a new local card titled `copyTitle(title)` at the end of the column the card is in here (a local move counts), carrying my description, due date, done and tags. It is sent through the create path, so decision 8 applies. The notice names the card (`"<title or 'A card'>" changed here and in the cloud in ways that can’t be merged. Yours is now "<copy title>".`) and shows on the board. The copy and the original's rewrite are one transaction, so a restart makes no second copy.
    - **Comments.** A clashing edit of my comment restores the cloud's text on the original and adds my text as a new local comment, posted through the add path (so a post that may have landed is not resent). The notice: `Your edit of a comment was also changed elsewhere, so it was posted as a new comment.`
    - **Once.** The copy is written in the same store transaction that rewrites the original, so a crash keeps both or neither, and nothing is sent before that transaction is stored. Once applied the merge no longer clashes, so merging the reminder again makes no second copy. The copy is sent like any create: its claimed address and payload are stored first (`uncertain`), and a create whose answer was lost is adopted, not sent twice.
    - **Without a conflict center** (`planMerge` with `recordable: false`) nothing changes: the server wins with the existing notice.

## Calls made without the owner

To be reviewed with the owner.

1. Booleans (done or completed) never conflict. Only the recurring schedule can.
2. Local sort order always wins, and tag sets always merge.
3. Restoring a card deleted in the cloud creates a new card. It does not undelete through PUT, which is undocumented behaviour.
4. Deletes go ahead without asking when the cloud only changed order, stamps or unknown properties.
5. Sync Issues is a sheet, not a route, and opens by itself only when no field or sheet is active.
6. The cleanup refactors happened before the sync work, on the same branch.
7. The Clear and smart-result delete recheck skips tasks reopened in the cloud automatically, with a notice.
8. "Discard My Change" names only the discard of a refused change; a refused create and a list that became read-only keep "Discard". A refused list delete offers Try Again / Discard My Change only (#30).
9. A `fields` conflict made moot by the cloud is released without asking (decision 12).
10. The Sync Issues sections keep their grouping but have no titles, and a failed save on the iPhone counts in Resolve Issues (N) without opening the sheet by itself.
11. Deletes made while signed out are not remembered: a kept item deleted then comes back on re-link (#54).
