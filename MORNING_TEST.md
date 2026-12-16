# Morning test on iPhone

Open Forgor in Expo Go on iOS 26+ and choose **Try with sample data**. Stay in demo through §5. Record the screen, taps and actual result for any failure. Take screenshots only in demo.

## 1. Home and lists

- [ ] Tap the middle of a Home row. The matching list opens in its own colour.
- [ ] Create a list. It appears after the other ordered lists.
- [ ] Rename it, change its icon and colour, then reopen Home. Your choices persist.
- [ ] Drag lists and groups in Edit mode. The new order survives leaving Edit.
- [ ] Move a list into a group, then delete the group. The list returns in stored order (ties sort by name).
- [ ] Create a Smart List. The name field takes focus.
- [ ] Tap the centre and far edge of tag and list filters. The circle toggles each time.
- [ ] Choose Next N Days. The stepper says “Days including today”.
- [ ] Save, change a filter and reopen the smart list. Results reflect the new filter.
- [ ] Search by several words and #tag. Only matching reminders appear.
- [ ] Open a tag on Home. Its count matches the results.
- [ ] Open Add, Repeat and card menus with no field focused. The keyboard should stay down (it rises in the simulator).

## 2. Reminder rows and details

- [ ] Type quickly and press Return. Exactly one new field has focus with the keyboard still up.
- [ ] Backspace on that empty row. The caret returns to the previous title’s end.
- [ ] Switch rows mid-word and reopen the list. The full edit survives.
- [ ] Type “Call tomorrow 5pm” and ignore the suggestion. The phrase stays in the title.
- [ ] Accept the suggestion. The phrase becomes a due date and time.
- [ ] Add notes, a link, tags, a timed date and weekly repeat in Details. Save and reopen to verify the values.
- [ ] Tap the notes, date and tags in turn. Each starts title editing without changing the row layout.
- [ ] Tap the link. It opens in the browser and the row does not enter title editing.
- [ ] With the keyboard down, scroll to the last row and tap (i). Details opens.
- [ ] Indent and outdent a child, then drag siblings. Expand the parent to verify their order.
- [ ] Add a section and try each sort mode. Manual restores your arrangement.
- [ ] Complete the weekly reminder. The next occurrence is one week later.
- [ ] Select two timed reminders and change the day with Time off. Each keeps its own clock time.
- [ ] Move a parent with **Move to List**. The success sheet offers **Done**.
- [ ] Tap Done and open the destination. The whole subtree is there.
- [ ] Select one disposable reminder and tap Delete. The confirmation says “1 reminder and its subtasks”.

## 3. Today, Scheduled, All and Completed

- [ ] Try the bubble and section + in Today and Scheduled. Scroll to the target heading if needed. The draft takes focus just beneath it.
- [ ] Tap + repeatedly and leave without typing. Home counts stay unchanged.
- [ ] In Today → More → Edit Titles, append “next week” to a reminder and accept the chip. Its row stays pinned in place.
- [ ] End editing. The reminder leaves Today and appears under its new date in Scheduled.
- [ ] If testing across midnight, keep a Scheduled title active. Its date section stays below Overdue.
- [ ] With Show Completed off in All, finish the last open child under a completed parent if available. Both disappear after a short delay.
- [ ] Complete a disposable family and leave another reminder open. Confirm **Completed → … → Clear** for all dates. The family disappears and the open reminder remains.
- [ ] Swipe-delete a spare list and confirm. It disappears from Home.

## 4. Deck and comments

- [ ] Create a board and recolour it using Custom. The new colour persists after reopening.
- [ ] Add, rename and reorder columns. Swipe and jump in Columns to verify their order.
- [ ] Swipe past the last column. New Column has its own label outside the page count.
- [ ] Add a card and use Move to… to change columns. It appears in the destination.
- [ ] Set a due date for today. Today and Scheduled show the card with its board name.
- [ ] Mark it done in Today. It leaves the open due results.
- [ ] Edit a long description with bold, a list and a link. Save and reopen Markdown to verify the full text.
- [ ] Recolour a label and save, then delete a spare label. Each action returns to the Labels manager.
- [ ] Remove a label from one card. It stays available on the board.
- [ ] Send a comment. Send shows progress and blocks a second submission while posting.
- [ ] On success, check the composer. The submitted draft clears and the keyboard stays down without a dismissal warning.
- [ ] If delivery takes time, type a second draft before it finishes. The new text survives.
- [ ] Long-press your comment to edit it. The revised text appears in the thread.
- [ ] Delete your comment. The count drops by one.
- [ ] Start deleting a spare board. The warning names the columns and cards that would go too.

## 5. Display and VoiceOver on iPhone

- [ ] Switch between 12- and 24-hour time, reopening Expo Go each time. Reminders and Deck agree on the afternoon hour.
- [ ] Try light and dark mode. The selected calendar day stays legible even with Expo Go’s black selection tint.
- [ ] At the largest Dynamic Type size, inspect Home, Edit and Details. Names and date shortcuts fit without mid-word breaks.
- [ ] Compare Today’s Deck caption to reminder notes. It scales like secondary text.
- [ ] Check List and Columns. Card previews scale with text size and stay within two lines.
- [ ] Open Card Details and the description editor. The title, editing controls and comment field remain readable.
- [ ] With VoiceOver, traverse Home in Edit mode. Reorder announces the list name once.
- [ ] Toggle Date, Time and card Done. Each announces one named switch and its state.
- [ ] Select and deselect a reminder. Its spoken name stays stable while the selected state changes.
- [ ] Traverse the multi-select toolbar and Date and Move to List sheets. Each action including Done has a clear spoken name.
- [ ] Check column position, comment count and a delete alert. VoiceOver reaches each item in reading order.
- [ ] Tap Leave demo, then cancel. Your sample edits remain.

## 6. Your account, owner only

Confirm **Leave demo** to discard sample changes. Sign in yourself with **Sign in with Nextcloud** and approve in the browser. The app writes directly to your account. Use only disposable data in a dedicated **Spike Test** list and board. Avoid global Clear and keep personal information out of reports.

- [ ] In Nextcloud Tasks on the web, under **Spike Test**, create a parent and two children with synthetic titles. Drag them into a distinctive order. Add multiline notes, a link, two tags and a priority if offered.
- [ ] Create one all-day task and one timed task with a start and a later due time. Add a single tag containing a comma if the web form allows it.
- [ ] Create a weekly timed series ending after three occurrences, a one-occurrence series (COUNT=1) and a daily series ending on its first due day (UNTIL). Add an all-day repeat and a timed repeat ending on a later date.
- [ ] If the web form lacks an option, mark it unavailable and use Forgor for that comparison. Keep untouched web originals for fixture capture. Use separate copies for edits.

- [ ] Refresh Forgor, compare the fixtures, change only a title and refresh Tasks. Check dates, hierarchy, notes, link, tags and existing priority survived.
- [ ] Check the comma tag stays one chip. If order looks lost, switch Tasks to Manual sort. Compare a new list's position after refresh.
- [ ] Complete the weekly series once in Forgor. Check the web shows one open task a week later, the same start-to-due span and two occurrences left.
- [ ] Complete COUNT=1 and final UNTIL tasks. Both should close. Note if the web still shows a repeat badge. Reopen a plain completed task too.
- [ ] Compare the “ends on” day on phone and web in the same time zone, especially timed repeats near midnight.
- [ ] On the test board edit a description and due date in Forgor. Check Markdown, labels and comments in Deck. Change a title on the web and refresh the phone.
- [ ] Switch a dated series between timed and all-day. Its last occurrence stays on the intended day.
- [ ] Remove a disposable due card on the web, then open its stale Today row. Confirmed removal updates the Home count.
- [ ] If that read fails temporarily, the card should stay visible.

### Recovery (skip unavailable conditions and copy important text first)

- [ ] Disconnect and edit a reminder. The list shows a failure banner.
- [ ] Tap Dismiss where offered. The banner closes without dropping the pending edit.
- [ ] Reconnect and tap Retry if still needed. The change reaches the web.
- [ ] For a permanent refusal on an existing task, tap Revert. Only that rejected edit returns to the server version.
- [ ] For a refused new reminder, use Discard. Only that unsaved reminder goes away.
- [ ] Edit the same task on the web before reconnecting. A 412 conflict leaves the server version with a notice.
- [ ] If a move fails, tap Move Results or Retry Move. The action opens the result or retries without firing Dismiss.
- [ ] If a list vanishes while typing, look for **List Unavailable** with the unsaved count in place of editable rows.
- [ ] On Home tap **Show Unsaved Titles**. The sheet opens with every kept title intact.
- [ ] Tap Copy and paste privately. The text matches and the pending count stays unchanged.
- [ ] If access returns, refresh and check the web. Kept titles never sync, even after the list returns.
- [ ] At expiry (401), compare counts. One queued edit and two kept titles should read as one change and two titles to copy.
- [ ] If switching accounts with pending work, cancel the discard confirmation. The expiry prompt returns with work intact.
- [ ] Renew the same account. Queued edits on available writable lists resume.
- [ ] Discard one kept title in the sheet. Only that record disappears.
- [ ] If comment delivery is uncertain, check the thread before resending. The draft remains available for review.

## 7. Known gaps and parked checks

- Expo Go’s DomWebView “Unable to find view” dev toast can cover the composer or multi-select toolbar. Dismiss it to continue.
- QA2 #11 was dropped to preserve keyboard focus. The + bubble can half-cover (i) while typing on the last row. Scroll to reach it.
- Smart lists do not scroll to an off-screen draft automatically. Scroll past long Overdue sections to focus it.
- Kept texts, drafts and queued edits live in memory only. Restarting the app loses them.
- Native VoiceOver speech, Dynamic Type, caret continuity and keyboard timing still need phone checks.
- XCTest hides multi-select toolbar icons and reads “Done Date” / “Done Move to List”. Verify both with VoiceOver.
- Alert buttons are absent from the simulator accessibility tree, so E2E cannot tap them.
- At accessibility sizes the Card Details description header stacks centred. This is cosmetic.
- QA missed comment edit/delete, board and label recolour, Move to column and offline/401/412 flows.
- Jest only for Move Results/Dismiss (needs a failed move), List Unavailable and Home’s kept-text notice (need a list to vanish while open). Demo cannot trigger these.
- Verify native taps independently. Show/Copy must never discard, Move Results/Retry Move must never dismiss and Retry must never revert.
- Missing or read-only lists can retain pending work after sign-in renewal.
- A lost MOVE response plus a failed refresh can obscure placement. Check both lists before retrying.
- Unfinished SQLite moves survive sign-out. A corrupt record blocks sending.
- A missing read after a PUT without an ETag may preserve only a later title edit. Verify other fields.
- Deck edits can race and late comment delivery can duplicate a resend. Copy relies on deprecated React Native Clipboard.
- Recheck embedded time zones after ical.js upgrades. A repeated autumn hour should use its first occurrence.
- Both merge runs passed all four demo flows. The owner must [link the repository to EAS Workflows](HANDOFF.md#ci) for automatic CI.
