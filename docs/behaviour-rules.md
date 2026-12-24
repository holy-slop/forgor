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

## Recovery rules

- A vanished list leaves Home counts and smart results. Retire its active editor even if the list returns before blur. Keep each typed title separately for Copy or Discard on the list and Home. Never enqueue those texts. Expiry counts them separately from changes to sync. Switching accounts with pending work requires discard confirmation.
- Show failures as banners and queue one-time notices separately. A permanent refusal lets other tasks proceed. Retry the write explicitly or revert only the unchanged rejected revision (Discard for a new reminder). Offline, authentication, timeout, rate-limit and server failures can resume. Handle 412 as a conflict.
- Permissions are rechecked; a refused edit rolls back to the confirmed state, so a newly read-only calendar cannot keep accepting writes.
- Completed → Clear verifies surviving children before deleting parents. Confirmed missing cards refresh the due feed. A transient read failure leaves the row visible.
- Send queues a comment and clears only the submitted draft revision; the text stays visible as "Waiting to send" until it posts, also offline and across restarts. Authentication rejection waits for renewal. Uncertain delivery refuses the op ("may already be posted"): only Retry resends it.
- Wire-level policy (412, lost responses, Deck 404s, 401): [Client recovery policy](nextcloud-api.md#client-recovery-policy).
