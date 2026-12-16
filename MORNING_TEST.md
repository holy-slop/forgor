# Morning test on iPhone

Open Forgor in Expo Go on iOS 26+. Start with **Try with sample data**. Work down the page in order. If something fails, note the screen, taps and expected and actual results. Keep any screenshots in demo mode.

## 1. Demo essentials

- [ ] Check Home counts, list colours, tags and My Decks. Check the edges of a list row.
- [ ] Tap the middle of Home rows / Date switch / Delete List (fixed in P11 — confirm). Try Time too. Cancel the deletion.
- [ ] Create a list. Check its position, rename it, change icon and colour, drag it and reopen it.
- [ ] In that list, type quickly, press Return, then Backspace on the empty row and tap +. Check keyboard continuity and the caret at the end.
- [ ] Switch rows mid-word and reopen. Check the full title survived. Tap + three times in Today and leave. Counts should stay unchanged.
- [ ] In a long list, Today, Scheduled and All, tap the last title to edit it. Scroll to the bottom and confirm the + bubble no longer covers the last row's info button. Tap it to open details.
- [ ] Type “Call tomorrow 5pm”. Ignore the chip once, then accept it. Only acceptance should strip the phrase. Try “3/4” and “14:30” alone for false suggestions.
- [ ] In details add notes, URL, tags, due date, time and weekly repeat. Cancel once, then save and reopen. Check calendar and wheel values.
- [ ] Add subtasks, swipe to indent and outdent, collapse, expand and drag siblings. Move a parent to another list and check the whole subtree.
- [ ] Complete the repeating reminder and check the next date. Complete and reopen a plain reminder. Check Today, Scheduled, All and Completed.
- [ ] Open a Deck board. Switch List → Columns, swipe pages, jump back and check the selected column and page dots.
- [ ] Add a card, change title and due date, add a label and reopen. Check the board name and overdue colour in Today and Scheduled. Mark done and reopen.
- [ ] Edit a long description with bold, a list and a link. Save, reopen and inspect Markdown source. Check the full text survives the two-line board preview.
- [ ] Add, edit and delete your own comment. Check count, author and keyboard dismissal.

## 2. Device checks and remaining demo flows

- [ ] Open Home Add, Repeat and card menus with no field focused. Does the keyboard rise or cover actions? This also happened in Photos on the simulator.
- [ ] Switch between 12-hour and 24-hour time in iOS. Reopen Expo Go each time. Check Hermes renders the same afternoon time correctly in reminders and Deck.
- [ ] Check the selected calendar day is legible in light and dark mode. Black selection is a known Expo Go tint limitation.
- [ ] Watch for a development toast mentioning DomWebView on card open. Check separately whether the rich editor loads and saves.
- [ ] With VoiceOver, activate a Home row in Edit mode. Check switch names and states, comment counts and column position.
- [ ] At accessibility text sizes check notes, dates, tags and Today card alignment. In dark mode check badge contrast and stray lines around board headings.
- [ ] Search by multiple words and #tag, open a result and edit it. Open a Home tag and check its count.
- [ ] Create a custom smart list with tag and list filters. Change a filter, check results, then delete it.
- [ ] Create and rename a group, move lists in and out, reorder groups and delete the empty group.
- [ ] Add, rename and delete a section. Check empty states and manual drag. Switch Sort By to title, date and back to manual.
- [ ] Multi-select differently timed tasks. Change the day and check both times survive. Set a shared time, tag, move, complete and delete test rows.
- [ ] Toggle Show Completed in a list and All. Check an open repeating child remains reachable under a completed parent. Try Clear and check open children survive.
- [ ] Swipe-delete the disposable list and verify the confirmation and Home count.
- [ ] Create and rename a board. Add, rename and reorder columns. Drag cards within a column and use Move to across columns.
- [ ] Create, recolour and rename a label. Remove it from one card and verify it remains on the board. Delete it in the label manager.
- [ ] Try List swipes and Columns menus. Archive one card and delete another. Delete a spare column, archive a board and delete a separate test board.

## Polish outcomes to confirm (not simulator-verified yet)

- [ ] Lists: a new list takes the next calendar order (highest order plus one) and appears after ordered lists, in demo and on Nextcloud. Lists without an order sort last by name. Home and Today + must agree on the default list.
- [ ] Multi-select Date with Time off keeps each reminder's own clock. For a reminder imported with a time zone, the wall clock in that zone is kept. In a repeated autumn hour the first occurrence is used (RFC 5545).
- [ ] All with Show Completed off keeps a just-completed child under its completed parent for the linger time, then both disappear.
- [ ] Deck board rows show a two-line plain-text preview. Underline (`__text__`) and table text match what the editor shows, long descriptions stay quick to scroll and a description of one long word or emoji family is cut cleanly.
- [ ] Deck wide boards: page dots, "n of m" and the spoken position, including Add Column. Overdue Deck captions turn red at the due second without leaving the screen.
- [ ] Remove Label on a card keeps the label on the board. Dark blue badges use white text.
- [ ] Posting a comment dismisses the keyboard, also when the send fails (text is kept).

## 3. Your server, owner only

**Leave demo** discards the sample session. Sign in yourself with **Sign in with Nextcloud** and approve in the browser. The app writes directly to your account. Use only disposable data in a dedicated **Spike Test** list and board. Avoid global Clear and keep personal information out of reports.

### Make fixtures in Nextcloud Tasks on the web

- [ ] In **Spike Test**, create a parent and two children with synthetic titles. Drag them into a distinctive order. Add multiline notes, a link, two tags and a priority if offered.
- [ ] Create one all-day task and one timed task with a start and a later due time. Add a single tag containing a comma if the web form allows it.
- [ ] Create a weekly timed series ending after three occurrences, a one-occurrence series (COUNT=1) and a daily series ending on its first due day (UNTIL). Add an all-day repeat and a timed repeat ending on a later date.
- [ ] If the web form lacks an option, mark it unavailable and use Forgor for that comparison. Keep untouched web originals for fixture capture. Use separate copies for edits.

### Round trip and recovery

- [ ] Refresh Forgor, compare the fixtures, change only a title and refresh Tasks. Check dates, hierarchy, notes, link, tags and existing priority survived.
- [ ] Check the comma tag stays one chip. If order looks lost, switch Tasks to Manual sort. Compare a new list's position after refresh.
- [ ] Complete the weekly series once in Forgor. Check the web shows one open task a week later, the same start-to-due span and two occurrences left.
- [ ] Complete COUNT=1 and final UNTIL tasks. Both should close. Note if the web still shows a repeat badge. Reopen a plain completed task too.
- [ ] Compare the “ends on” day on phone and web in the same time zone, especially timed repeats near midnight.
- [ ] On the test board edit a description and due date in Forgor. Check Markdown, labels and comments in Deck. Change a title on the web and refresh the phone.
- [ ] Optional offline check after loading the app. Disconnect, edit a test task, look for the offline notice, reconnect and verify sync without quitting.
- [ ] For a conflict, edit the same test task on the web before reconnecting. Check for a 412 conflict notice and the server version.
- [ ] If the session expires (401), sign back into the same account. Verify pending work and drafts survive. Check the thread before resending a comment.

## Demo automation

E1 is complete. `e2e/run-flows.sh` covers reminders and repeat, list management, Today and search, and Deck card editing. For the one-time EAS Workflows setup, go to the Expo dashboard, open the project → GitHub, install the Expo GitHub app, connect the repository and set the base directory if needed. Pushes to main then run `e2e-ios.yml` in demo mode only. Each run uses a paid simulator session.

## Known gaps and parked checks

- Alert buttons are missing from VoiceOver (Expo Go limitation, known).
- Native keyboard continuity and first-responder timing after POL-B were checked in unit tests only. Verify on device.
- Embedded-timezone reads rely on ical.js expanded UTC transitions. Recheck the DST-overlap case on an ical.js upgrade.

- Drafts and dirty changes live in memory. Killing the app during recovery can lose work.
- Copy for stranded comments uses deprecated React Native Clipboard. A future SDK change may break it.
- A lost MOVE response plus failed refresh can leave placement unclear. Check both lists before retrying.
- A missing read after a PUT without an ETag can preserve only a later title edit. Verify other fields.
- Unfinished move records survive sign-out in SQLite. A corrupt record blocks a move before it sends.
- Deck edits can race between read and save. A late comment delivery can duplicate an explicit resend.
- Simulator QA skipped groups, custom lists, tag views, bulk actions, sorting, Clear, Show Completed and empty states. Check counts and surviving rows.
- Card Details in Expo Go (symlink-free node_modules, demo): each DOM description editor mount raises a dev LogBox "Uncaught (in promise): Unable to find the 'DomWebView' view with tag N" (stack is only promiseRejectionTrackingOptions.js onUnhandled; dev-only, likely native flush/inject on an unmounted DOM view). Dismiss it; Deck editing still works.
- Simulator QA skipped board, column and label management, moves and archive. Check destinations and removals.
- Demo QA could not verify offline, expiry or conflict handling. Recovery still needs owner checks.
