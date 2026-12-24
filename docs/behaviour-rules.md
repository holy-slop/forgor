# Behaviour rules

Rules that are easy to break. Read them before changing editing, dates, sync or recovery.

## Editing and data

- **Dates.** Never parse a `YYYY-MM-DD` with `new Date(...)`: that is UTC midnight and shows all-day dates a day early west of UTC. Use the helpers in `src/model/due.ts`. Test date logic in more than one time zone.
- **Blank tasks are never sent.** A row made with Return reaches the server only once it has a title, so Return does not cost a PUT plus a DELETE.
- **Drafts and inline titles.** The last known title wins when Return, +, Backspace, switching rows or the timeout retires a field: check the JS mirror, the captured text, the last blur and the native text. Commit nonblank text even while focus is pending, discard only blanks, fall back to JS if the native read fails.
- **Details sheets stage edits** until Done (or a subtask hop), so Cancel discards only the current draft. An unchanged field is never written. Clearing Due also clears Repeat so no hidden rule remains.
- **Date suggestions** remove the phrase from the title only when the chip is accepted. Reject any match containing a yearless numeric date (`3/4`, `3.4`) or a bare clock (`14:30`); keep word dates and explicit cues ("tomorrow 5pm", "at 14:30").
- **Sorting and the active field.** Drag only within manual order, and hold a new row beside its anchor while it is edited, so sorting never moves the field being typed in.
- **Multi-select** acts on subtree roots for complete, move and delete, and applies dates and tags per task. Smart-result delete rechecks descendant identities on confirmation (hidden children can change while their count stays the same).
- **Completed → Clear** deletes only eligible completed tasks, reparents surviving open children first and skips read-only lists, so clearing a parent never removes open children.
- **Local metadata.** Deleting a list forgets its local settings and group links, but smart-list filters keep the missing list's selection, so a missing list never widens a query to every list. A new list's calendar is remembered through icon retries so a partial save never creates a duplicate.
- **Rich text.** Descriptions are shown read-only through TipTap and edited as raw Markdown; nothing serialises Markdown from the editor. Pin the TipTap packages and `marked` together and keep the headless render tests (`deck/editor/__tests__/render.test.ts`): a bump can silently change how supported syntax renders. Viewing a description must never write it, even with trailing whitespace or CRLF; it is written only after a real edit.

## Sync and conflicts

Every case and its result, with the numbers the code cites, is in the [conflict catalogue](conflicts.md).

- **Store before send.** Every local change is written to the account's records (`SyncStore`) before its worker may send it, and a PUT's payload is stored as `uncertain` before it goes out. A crash between a PUT that landed and its stored answer then shows up as a 412 whose fresh copy matches a candidate, and the write continues instead of conflicting. A Deck op is deleted from the store only with its commit.
- **Merge three ways, write only what changed.** The base is the last server copy the change was made on, mine is the current local copy, cloud is a fresh read. Equal sides or a one-sided change never ask. A task merge is written onto the fresh ICS (`updateTodoIcs(fresh.ics, …)`) with its ETag, so properties Forgor doesn't edit survive; a card write is a full PUT over the fresh read, so start date, owner, assignees and archived stay the cloud's. Never replace this with "server wins" or "last write wins".
- **Merge rules** (both sides changed differently):

  | What | Rule |
  | --- | --- |
  | Reminder title, card title, comment | Word merge (`mergeText`); changes to neighbouring words merge; the same words changed both ways, or words added at the same spot, are a `text` conflict |
  | Reminder notes, card description | Line merge; changes to neighbouring lines merge; the same lines changed both ways, or lines added at the same spot, are a `text` conflict |
  | Reminder due, start and repeat | One unit, a `scalar` conflict ("Date and Repeat"). Instants compare by epoch, so another time-zone form of the same instant is no change; both sides advancing the same occurrence is equal |
  | Card due date | `scalar` conflict (date-only compares as its 23:59 instant) |
  | Completed, done | Never conflicts: the side that flipped wins; when both are done the cloud's timestamp stays |
  | Tags, card tags | Never conflict: set merge (tasks by `tagKey`, cards by label id); cloud order first, local additions appended |
  | URL, parent | `scalar` conflict |
  | Task, list and column order, card order in a column | Never conflicts: local wins if it changed |
  | List, board, column and tag name, colour, list icon | `scalar` conflict |
  | Anything Forgor doesn't edit, stamps | Always the cloud's |

  A tag created or renamed here to a name the board already has merges into that tag. A delete goes ahead without asking when the cloud only changed order, stamps or properties Forgor doesn't show; otherwise it asks (`deletedEdited`). Clear Completed and smart-result deletes skip, with a notice, a task the cloud reopened or gave an open subtask.
- **Held, not lost.** An item with a conflict is held: it is not sent and (for a new reminder) its subtasks wait, but it stays editable. The auto-merged fields apply at once; conflicted fields show mine. The conflict stores `base` and `cloud` only: "mine" is read from the current local copy, so Keep Mine applies the latest edit. A new edit never resolves a conflict by itself. In a board queue a held op holds later ops on the same card, deleting its column or a tag it carries, and archiving or deleting the board; other cards keep syncing. A resolution is an ordinary local change (set fields, unhold, kick the worker); if the cloud changed again meanwhile it produces a new conflict.
- **The editor gate.** The conflict sheet (`ConflictSheet`, mounted once in `Root.tsx`) opens by itself only when the number of conflicts grew and `editingActivity` is zero: no focused title or card field, no open list or board search, no search typed on Home, no details, settings, list panel, board or kept-titles sheet open. Otherwise it waits until both hold. Conflicts restored at a cold start (from before) don't open it; only ones recorded after the stored conflicts were read do. **Later** closes it until the count grows again and keeps the choices made so far (a choice goes when its conflict's sides change). **Done** applies every section whose choices are complete; the rest stay. Home's ••• keeps **Resolve Conflicts (N)** enabled while Home's list actions wait. Any new text field or sheet must register with `useEditingActivity`, or the editor can cover it.
- **Offline is quiet.** An offline failure is a state, not an error: no banner, no `error` text. Home, list screens, smart results and the board screen show the status line "Offline · N changes waiting" (`src/ui/statusLine.ts`), below any storage line. N counts unsent tasks, Home's running writes, queued moves, tag edits made everywhere without a board listing (once planned onto boards they count as those boards' ops), the live board controllers' queued ops and board creates, plus open conflicts that no counted work stands behind (a held item counts once). Kept titles never sync and are not counted. Sign-in prompts, refusals, server and storage failures keep their own banners.
- **Discard paths.** Signing out or switching accounts with pending work asks, then clears the account's records (`AccountRuntime.discard`); a restart or renewing an expired sign-in keeps them. A conflict's Discard (a list gone or read-only in the cloud, a refused board create, a comment on a deleted card) drops that item's unsent work and its conflicts. A refused Deck op's Discard rolls back its optimistic change; a refused task write reverts to the server copy (Discard for a new reminder). Discarding a list, board or account removes its conflicts. Copy never discards.

## Recovery rules

- A vanished list leaves Home counts and smart results. Retire its active editor even if the list returns before blur. Keep each typed title separately for Copy or Discard on the list and Home. Never enqueue those texts. Expiry counts them separately from changes to sync. A list gone or read-only in the cloud with unsent work becomes a `containerGone` or `readOnly` conflict (Recreate List or Discard, with Copy). Switching accounts with pending work requires discard confirmation.
- Show failures other than offline as banners and queue one-time notices separately; offline is the status line (see [Sync and conflicts](#sync-and-conflicts)). A permanent refusal lets other tasks proceed. Retry the write explicitly or revert only the unchanged rejected revision (Discard for a new reminder). Offline, authentication, timeout, rate-limit and server failures resume: the sync scheduler retries stalled work with backoff. A 412 goes to the merge.
- Permissions are rechecked; a refused edit rolls back to the confirmed state, so a newly read-only calendar cannot keep accepting writes.
- Completed → Clear verifies surviving children before deleting parents. Confirmed missing cards refresh the due feed. A transient read failure leaves the row visible.
- Send queues a comment and clears only the submitted draft revision; the text stays visible as "Waiting to send" until it posts, also offline and across restarts. Authentication rejection waits for renewal. Uncertain delivery refuses the op ("may already be posted"): only Retry resends it.
- Wire-level policy (412, lost responses, Deck 404s, 401): [Client recovery policy](nextcloud-api.md#client-recovery-policy).
