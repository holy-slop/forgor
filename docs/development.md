# Development

## Run in Expo Go

From a clean checkout with Node.js and npm installed, run

```sh
npm ci
npx expo start --go
```

Add `--tunnel` (and a fixed `--port` if you like) when the phone is not on the same network; see [Dev server and Fast Refresh](#dev-server-and-fast-refresh).

Open the QR code on an iPhone with a compatible Expo Go on the same network. It opens straight into Home on the iPhone's own store and needs no sign-in; Home's ••• → Nextcloud… → Use Demo Server syncs with a demo server kept on the phone, seeded with sample lists and boards and a conflict of every kind (see [Demo conflicts](#demo-conflicts)).

Run Metro from a checkout with its own installed `node_modules`, including for editor and rich-text checks. A worktree symlink to dependencies outside the project can pass tests while Expo DOM components fail to load in development. Use the checkout containing the dependencies and the revision you want to test.

### Dev server unit

On the owner's machine the tunnel server runs as a systemd user unit, `~/.config/systemd/user/forgor-expo.service` (not enabled at boot):

```ini
[Unit]
Description=Forgor Expo dev server (Expo Go, tunnel)

[Service]
WorkingDirectory=/home/user/work/forgor
Environment=CI=0
Environment=PATH=/usr/local/bin:/usr/bin:/bin
ExecStart=/usr/bin/npx expo start --go --tunnel --port 8199
Restart=no

[Install]
WantedBy=default.target
```

Start it with `systemctl --user start forgor-expo`, stop it with `systemctl --user stop forgor-expo`, and read the tunnel address and bundler output with `journalctl --user -u forgor-expo -f`. Every start gives a new `*.on.expo.app` host: open it as `exps://<host>` in Expo Go. Run it from the main checkout (which has its own `node_modules`), and restart it after dependency changes. Agents use this unit instead of a long-running background shell.

### Dev server and Fast Refresh

- Expo Go turns `exp://` into plain HTTP. The `*.on.expo.app` tunnel answers with `301` to HTTPS, and the Fast Refresh websocket cannot follow a redirect, so live updates silently never arrive (full loads do). Open `exps://<host>` or use Expo Go's Development servers list.
- Every restart of `npx expo start --tunnel` gives a new host. If the phone shows stale code, check `ss -tn state established '( sport = :8081 )'` (or the port in use) for a live client, then ask the owner to reopen the project.

## Checks

```sh
npx jest
npx tsc --noEmit
npx expo lint
scripts/leak-check.sh
```

Jest covers the model and codec, the local store and device metadata, the sync engine against the demo server's memory servers (lost responses, refusals, crash windows), the backend adapters and clients, the account connection, platform adapters, feature interactions, description rendering and script guards. Tests live beside their modules in `__tests__`. Write a failing test first for model and data changes. For device checks see [Checking on a phone](#checking-on-a-phone).

Run the leak check before pushing. It scans committed changes against local `origin/main`, commit messages and staged and unstaged changes. Missing local configuration skips the corresponding checks with a warning. UI checks use the device's own store or the demo server, never a real account; CI needs neither.

## CI

EAS Workflows run `.eas/workflows/checks.yml` (Jest, tsc, lint on a Linux worker) on every push and on pull requests targeting main. CI never sees Nextcloud credentials.

**Link EAS Workflows once.** In the Expo dashboard, open the project → GitHub, install the Expo GitHub app, connect the repository and set the base directory if needed. Verify a `checks.yml` run appears on the next push.

### iPhone releases

Pushing a version tag such as `v0.1.0` runs the [iOS release workflow](../.github/workflows/release-ios.yml). It builds Forgor for an iPhone on a GitHub-hosted Mac and publishes `Forgor.ipa` to the matching GitHub Release. The workflow needs no Apple signing credentials.

To retry a failed release with the latest workflow, select **Run workflow** from `main` and enter the existing version tag. The workflow checks out the tagged source.

In AltStore Classic or SideStore, open **Sources**, tap **+**, and paste the Forgor source URL. Install Forgor from the source on iOS 26 or later. You can also import the IPA directly into SideStore. With a free Apple Account, refresh the signing every seven days. The build bundles the app code and assets, so it launches without Metro. [Forgor source URL](https://github.com/holy-slop/forgor/releases/latest/download/altstore.json)

The release workflow generates `altstore.json` from the unsigned IPA and publishes both files together. The source URL follows the latest GitHub Release. Before tagging a new release, change `expo.version` or `expo.ios.buildNumber` in `app.json` so the stores detect the update. AltStore can display the GitHub tag as the marketing version. [AltStore update instructions](https://faq.altstore.io/developers/updating-apps)

## Checking on a phone

Device checks happen on the owner's iPhone: open Forgor in Expo Go on iOS 26+; it opens on the iPhone's own store and needs no account. Agents never sign it in to the real server (the app has no write guard); sync is checked with **Use Demo Server**. Record the screen, taps and actual result for any failure, and take screenshots only of the device's own data or the demo server. Things worth checking by hand because nothing else covers them:

- Native VoiceOver speech, Dynamic Type at the largest size, light and dark mode, 12/24-hour time, caret continuity and keyboard timing.
- Taps on multi-button rows (see [SwiftUI List rows](expo-ui.md#swiftui-list-rows)).
- Comment edit and delete, board and tag recolour, Move to column and the 401 flow were never covered by an automated or QA run.
- Card descriptions: open several cards, one after another, and edit and close a description; tapping a description starts editing.
- Typing cards on a large board (a long column in the Columns view): Return on the last card opens the next row as promptly as Return on a card in the middle. A change renders only the columns it touched (`sameEntryFor`, `BoardSession`'s column views).
- Accounts, locations and Sync Issues: see the checklists below.
- Interop with tasks *created in the Nextcloud Tasks web app* is still proven only by fixtures modelled on the web's source. Pending on a real account: recurrence end dates ("ends on" day near midnight), whether the web still shows a repeat badge after the final occurrence, and tags containing an escaped comma.

### Demo menu

While the demo server is connected (Home's ••• → **Nextcloud…** → **Use Demo Server**), Home's ••• menu ends with a **Demo** submenu (`features/home/DemoMenu.tsx` over `data/demo/server.ts`). Every item runs a sync pass after its change. The conflicts come with a fresh demo server ([Demo conflicts](#demo-conflicts)).

- **Go Offline / Go Online.** Offline, the demo's CalDAV and Deck servers fail every request the way `fetch` does without a network; nothing shows for it, and edits wait. Going online syncs them.
- **Fail Next Move.** The next move between lists fails once with server trouble. Use it online: an offline move just waits.
- **Hide a List.** A submenu of the demo server's lists. The chosen list leaves the server's listing at once, as if unshared elsewhere: the pass removes it from the iPhone, or, with unsent changes in it, asks in Sync Issues as deleted in the cloud. It stays hidden until the app restarts; then the server lists it again. Once every list is hidden, the submenu goes.

### Demo conflicts

A fresh demo server (the first Use Demo Server, or the next one after a Disconnect) starts with a conflict of every kind the Sync Issues sheet shows that edits on two sides can make, each held by its real owner, plus one reminder and one card kept as copies (decision 13). `data/demo/conflictSeed.ts` makes them with the real pieces while the Nextcloud… sheet waits: a pass, edits on the memory servers as another device makes them, the iPhone's own edits through the store (one transaction, no pass in between), then passes that meet the conflicts and send the copies. The screens are told nothing until it is done (`Workspace.quietly`), so Home shows the demo once, conflicts included. A demo restored at launch keeps its state and is not seeded again. A seed that fails is logged (`demo: seeding the conflicts failed: <category>`) and leaves a clean demo: what it made is removed and a new demo server connects without conflicts. So does a seed the app quit during, at the next launch (`demo: clearing an unfinished seed`).

| Where | Here | In the cloud | Row |
| --- | --- | --- | --- |
| Reminders › Plan trip | Retitled "Plan a summer trip" | Retitled "Plan the ski trip" | None: "Plan a summer trip (copy)" beside it, with a notice in Reminders |
| Reminders › Pay rent | Due a day later | Due four days later | Reminder `fields` (#5) |
| Reminders › Call dentist | Retitled | Deleted | Reminder `editedDeleted` (#14) |
| Work › Submit expenses | Deleted | Retitled | Reminder `deletedEdited` (#15) |
| Groceries › Pears | Moved to Reminders | Moved to Home | Reminder `moveClash` (#22) |
| Home | Renamed "Household" | Renamed "Home & Garden" | List `fields` (#26) |
| Book Club | A reminder retitled | List deleted | List `containerGone` (#28) |
| Old Projects | List deleted | A reminder added | List `containerDeleteChanged` (#29) |
| Family Chores | A reminder retitled | Shared read-only | List `readOnly` (#30) |
| Launch Plan › Draft the announcement | A description line changed | The same line changed | None: "Draft the announcement (copy)" in To do, with a notice on the board |
| Launch Plan › Pick a venue | Due a day later | Due four days later | Card `fields` (#33) |
| Launch Plan › Order team T-shirts | Retitled | Deleted | Card `editedDeleted` (#40) |
| Launch Plan › Book a photographer | Deleted | Description changed | Card `deletedEdited` (#40) |
| Launch Plan › Plan the Q1 roadmap | Moved to In progress | Moved to Done | Card `moveClash` (#37) |
| Launch Plan › Review the pricing page | Moved to Ideas | Ideas deleted | Card `containerGone` (#41) |
| Launch Plan › Set up analytics | A checklist item ticked | Archived | Card `editedDeleted`, archived (#39) |
| Launch Plan › my comment on the announcement | Edited | Deleted | Comment `editedDeleted` (#49) |
| Website Refresh | Renamed "Website Relaunch" | Renamed "Website Redesign" | Board `fields` (#47) |
| Website Refresh › This week | Renamed "Now" | Renamed "In progress" | Column `fields` (#43) |
| Website Refresh › Later | Renamed "Someday" | Deleted | Column `editedDeleted` (#52) |
| Website Refresh › Old designs | Deleted | A card added | Column `containerDeleteChanged` (#44) |
| Website Refresh › Copy tag | Renamed "Writing" | Renamed "Content" | Tag `fields` (#46) |
| Website Refresh › Bug tag | Renamed "Fix" | Deleted | Tag `editedDeleted` (#53) |
| Website Refresh › Write the FAQ | A comment added | Card deleted | Comment `containerGone` (#50) |
| Team Offsite | A card retitled | Board deleted | Board `containerGone` (#47) |
| Summer Party | Board deleted | A card added, another retitled | Board `containerDeleteChanged` (#47) |

Not seeded, because edits on two sides can't make them: the `readOnly` rows of a refused change, create or move (they need the server to refuse a write, decision 10), unreadable saved changes, a re-link after signing back in (#54), and a list or board moved to this iPhone while the cloud changed it (#55: the cloud has to change it between the move's first pull and its delete).

### Accounts, locations and Sync Issues on the phone

The demo server keeps its data across restarts until it is disconnected. In demo, check:

- **Use Demo Server and the Demo menu.** Nextcloud… → Use Demo Server: the sheet waits a moment, then closes; the sample lists and boards appear at once beside the iPhone's own, with their conflicts (no half-made state shows first), and Home's ••• shows the Demo submenu nested inside it. Close Expo Go and reopen: the demo is still connected, with your edits and the conflicts you left open, and nothing new was added.
- **Sign in** (the owner only, with an account they are ready to let Forgor write to). Nextcloud… → address → Sign In opens the server's own login page; after granting access the sheet closes, the account's lists and boards appear and the iPhone's own stay. Cancelling the browser leaves everything as it was.
- **Sign out: Keep and Remove.** Disconnect (or Sign Out) asks Remove from This iPhone / Keep on This iPhone, with how many lists and boards are on this iPhone. Keep after renaming a demo list: they stay as the iPhone's own, the renamed one with its new name, and Location rows disappear. Use Demo Server again: it is a new demo server, so the kept lists and boards stay on the iPhone (the renamed one keeps its name) and the sample lists and boards come in beside them, with a new set of conflicts. Remove while the seeded conflicts are open (their changes are unsent): a second alert asks Remove Anyway; Cancel keeps everything.
- **Location in both directions.** In List Settings and Board Settings a Location row shows only while connected. Move an iPhone list and a board with comments to the demo server: they appear there with their reminders, cards and comments. Move one back: "Move to This iPhone?" first; afterwards Location says On This iPhone, the item keeps every change, and Archive is gone from Board Settings. Offline the move to the iPhone waits: Go Online, and it leaves the server.
- **Sync Issues.** Use Demo Server on a fresh demo (Disconnect first if one is connected). Once the Nextcloud… sheet closes, Sync Issues opens by itself with one row per seeded conflict ([Demo conflicts](#demo-conflicts)), grouped without headers; the two text clashes show as "Plan a summer trip (copy)" in Reminders and "Draft the announcement (copy)" in Launch Plan's To do instead of rows, and opening Reminders and Launch Plan shows each one's notice. Home's ••• shows Resolve Issues (N) until they are answered. Answer each row and check the result where it lives: Mine and Cloud of the dates and names, Restore with My Edits brings Call dentist and the T-shirts card back, Delete Anyway and Keep Cloud Version, Move to and Keep in, Recreate List and Recreate Column, Keep on This iPhone for Book Club, Family Chores and Team Offsite, Keep List, Keep Column and Keep Board bring the deleted ones back with what the cloud added, Unarchive and Apply, Post as New Comment, Recreate Tag, and the Discard and Accept Deletion choices.
- **Editor gate.** The Nextcloud… sheet is open while the seeded conflicts arrive: Sync Issues opens only once it closes. **Later** closes it; Home's ••• → **Resolve Issues (N)** reopens it, also while Home's own list actions are disabled.
- **Warning triangles** on held rows: reminders in their list, cards on their board, and both in smart results and tag results.
- **Menu rows.** Each issue is one row; only its label opens the native menu. The menu starts with a header line saying what clashed, destructive options (Delete Anyway, Discard, Discard My Change…) are red, the chosen option shows a check (and the row's triangle turns into a check), and Copy Text sits in its own group below: tapping it copies and does nothing else (it never resolves or discards).
- **Fail Next Move and Hide a List.** Fail Next Move, then move a reminder to another list online: the move goes through on a later pass by itself. Hide a List: Home and smart results drop it at once, and it is back after a restart.

### Known gaps

- Expo Go shows a dev-only "Unable to find the 'DomWebView' view with tag N" error when a card description opens: Expo's DOM wrapper sends the WebView its props before the native view under the SwiftUI host exists, and nothing catches the rejected promise. Mounting the WebView only after its container is placed (`DescriptionEditor.tsx`) did not stop it on the phone. Release builds show no error screen. Dismiss it.
- The + bubble can half-cover the (i) of the last row while typing (fixing it cost keyboard focus). Scroll to reach it.
- Smart lists do not scroll to an off-screen draft automatically. Scroll past long Overdue sections to focus it.
- Expo Go does not forward the calendar tint. Opening a menu with no field focused raised the keyboard on the simulator (also in Photos); confirm on the device.
- Polish to check on the device: board heading hairlines and the initial position of newly created lists.
