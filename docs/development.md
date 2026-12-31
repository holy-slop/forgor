# Development

## Run in Forgor Dev

Forgor Dev is the development app. It installs beside the released Forgor, loads its TypeScript from the dev server and shows changes as you save them. The two apps keep separate data: lists, settings and sign-ins in one never show up in the other. `APP_VARIANT=development` selects it in [`app.config.js`](../app.config.js); without that variable every build is the released app.

### Install it

1. On GitHub, open **Actions → Forgor Dev** and the newest successful run that contains the last native change, and download the **Forgor-Dev** artifact. If there is no such run, or its artifact is gone (GitHub keeps it for 90 days), start one: builds are only started by hand. Tap **Run workflow** and choose the branch that has the change, because GitHub preselects `main`.
2. Unzip it and open `Forgor-Dev.ipa` in SideStore on an iPhone with iOS 26 or later. With a free Apple Account, refresh it every seven days like the released app. Such an account allows three apps, SideStore included, so Forgor and Forgor Dev fill the limit.

Start and install a new build when the native side changed: the Swift code in `modules/native-drag/ios`, a package with native code, the Expo SDK, or the app's name, icon, plugins or other native settings in `app.json` or `app.config.js`. Changes to TypeScript, styles and images need no new install.

### Start the server and open it

From a clean checkout with Node.js and npm installed, run

```sh
npm ci
npm run dev -- --tunnel
```

Leave out `--tunnel` when the phone is on the same network. Add a fixed `--port` if you like. `npm start` does the same as `npm run dev`. Don't use plain `npx expo start`: without `APP_VARIANT` it serves the released app's configuration.

Scan the QR code with the iPhone's Camera; it opens Forgor Dev. Without the QR code, open this link on the iPhone, with the server's address URL-encoded:

```
forgordev://?__expo_url=<encoded address>
```

With a tunnel the address starts with `https://`. On the same network it is `http://`, the computer's IP address and the port. For example, `https://abc.on.expo.app` becomes `forgordev://?__expo_url=https%3A%2F%2Fabc.on.expo.app`. A tunnel gets a new address at every start; see [Dev server and Fast Refresh](#dev-server-and-fast-refresh).

Forgor Dev opens straight into Home on the iPhone's own store and needs no sign-in; Home's ••• → Nextcloud… → Use Demo Server syncs with a demo server kept on the phone, seeded with sample lists and boards and a conflict of every kind (see [Demo conflicts](#demo-conflicts)).

Run Metro from a checkout with its own installed `node_modules`, including for editor and rich-text checks. A worktree symlink to dependencies outside the project can pass tests while Expo DOM components fail to load in development. Use the checkout containing the dependencies and the revision you want to test.

### Dev server unit

On the owner's machine the tunnel server runs as a systemd user unit, `~/.config/systemd/user/forgor-expo.service` (not enabled at boot):

```ini
[Unit]
Description=Forgor dev server (Forgor Dev, tunnel)

[Service]
WorkingDirectory=/home/user/work/forgor
Environment=CI=0
Environment=PATH=/usr/local/bin:/usr/bin:/bin
ExecStart=/usr/bin/npm run dev -- --tunnel --port 8199
Restart=no

[Install]
WantedBy=default.target
```

Start it with `systemctl --user start forgor-expo`, stop it with `systemctl --user stop forgor-expo`, and read the tunnel address and bundler output with `journalctl --user -u forgor-expo -f`. The log shows the address but no QR code, so [open it with the link](#start-the-server-and-open-it). Run it from the main checkout (which has its own `node_modules`), and restart it after dependency changes. Agents use this unit instead of a long-running background shell.

### Dev server and Fast Refresh

- Open a tunnel address with `https`, as the QR code does. The tunnel answers `http` with a redirect to `https`. The app still loads that way, but the connection for live updates can't follow the redirect, so changes silently never arrive.
- Every restart with `--tunnel` gives a new host. If the phone shows stale code, check `ss -tn state established '( sport = :8081 )'` (or the port in use) for a live client, then ask the owner to reopen the project.

## Checks

```sh
npx jest
npx tsc --noEmit
npx expo lint
scripts/leak-check.sh
```

Jest covers the model and codec, the local store and device metadata, the sync engine against the demo server's memory servers (lost responses, refusals, crash windows), the backend adapters and clients, the account connection, platform adapters, feature interactions, description rendering and script guards. Tests live beside their modules in `__tests__`. Write a failing test first for model and data changes. For device checks see [Checking on a phone](#checking-on-a-phone).

Run the leak check before pushing. It scans committed changes against local `origin/main`, commit messages and staged and unstaged changes. Missing local configuration skips the corresponding checks with a warning. UI checks use the device's own store or the demo server, never a real account; CI needs neither.

### Swift tests

The Swift code in `modules/native-drag/ios` has its own unit and UI tests in `modules/native-drag/ios-tests`: a small app that is really dragged and typed in, in an iPhone simulator with iOS 26 and one with iOS 27. They need a Mac, so they run on GitHub, and only when started by hand: **Actions → Drag tests → Run workflow** ([workflow](../.github/workflows/drag-tests.yml)). Choose the branch that has the change; otherwise GitHub tests `main`. Run them after a change to the Swift code and after an SDK update. They use no EAS minutes. GitHub often has no machine for iOS 27 ("The job was not acquired by Runner"); then rerun that job.

Jest can't run Swift code. Tests that need the add-on's behaviour use the stand-in in `modules/native-drag/__mocks__`.

## CI

EAS Workflows run `.eas/workflows/checks.yml` (Jest, tsc, lint on a Linux worker) on every push and on pull requests targeting main. CI never sees Nextcloud credentials.

**Link EAS Workflows once.** In the Expo dashboard, open the project → GitHub, install the Expo GitHub app, connect the repository and set the base directory if needed. Verify a `checks.yml` run appears on the next push.

### iPhone releases

Pushing a version tag such as `v0.1.0` runs the [iOS release workflow](../.github/workflows/release-ios.yml). It builds Forgor for an iPhone on a GitHub-hosted Mac and publishes `Forgor.ipa` to the matching GitHub Release. The workflow needs no Apple signing credentials.

To retry a failed release with the latest workflow, select **Run workflow** from `main` and enter the existing version tag. The workflow checks out the tagged source.

In AltStore Classic or SideStore, open **Sources**, tap **+**, and paste the Forgor source URL. Install Forgor from the source on iOS 26 or later. You can also import the IPA directly into SideStore. With a free Apple Account, refresh the signing every seven days. The build bundles the app code and assets, so it launches without Metro. Before publishing, the workflow checks that it contains no development tools ([`scripts/check-release-app.sh`](../scripts/check-release-app.sh)). [Forgor source URL](https://github.com/holy-slop/forgor/releases/latest/download/altstore.json)

The release workflow sets the app version from the `vMAJOR.MINOR.PATCH` tag before Expo prebuild. It generates `altstore.json` from the unsigned IPA, checks that the IPA version matches the tag, and publishes both files together. The source URL follows the latest GitHub Release, and each manifest points to the icon from its own tag. [AltStore update instructions](https://faq.altstore.io/developers/updating-apps)

## Checking on a phone

Device checks happen on the owner's iPhone: open [Forgor Dev](#run-in-forgor-dev) on iOS 26+; it opens on the iPhone's own store and needs no account. Agents never sign it in to the real server (the app has no write guard); sync is checked with **Use Demo Server**. Record the screen, taps and actual result for any failure, and take screenshots only of the device's own data or the demo server. Things worth checking by hand because nothing else covers them:

- Native VoiceOver speech, Dynamic Type at the largest size, light and dark mode, 12/24-hour time, caret continuity and keyboard timing.
- Taps on multi-button rows (see [SwiftUI List rows](expo-ui.md#swiftui-list-rows)).
- Dragging in Forgor's own lists and boards, beside taps, swipes and scrolling, and Move Up and Move Down with VoiceOver. The [Swift tests](#swift-tests) drag in a small app of their own.
- Comment edit and delete, board and tag recolour, Move to column and the 401 flow were never covered by an automated or QA run.
- Card descriptions: open several cards, one after another; the raw Markdown shows until the rendered text is there. Tapping a description starts editing, and a tap elsewhere in the sheet renders the edit before Done.
- Typing cards on a large board (a long column in the Columns view): Return on the last card opens the next row as promptly as Return on a card in the middle. A change renders only the columns it touched (`sameEntryFor`, `BoardSession`'s column views).
- Accounts, locations and Sync Issues: see the checklists below.
- Interop with tasks *created in the Nextcloud Tasks web app* is still proven only by fixtures modelled on the web's source. Pending on a real account: recurrence end dates ("ends on" day near midnight), whether the web still shows a repeat badge after the final occurrence, and tags containing an escaped comma.

### Demo menu

While the demo server is connected (Home's ••• → **Nextcloud…** → **Use Demo Server**), Home's ••• menu ends with a **Demo** submenu (`features/home/DemoMenu.tsx` over `data/demo/server.ts`). Every item runs a sync pass after its change. The conflicts come with a fresh demo server ([Demo conflicts](#demo-conflicts)).

- **Go Offline / Go Online.** Offline, the demo's CalDAV and Deck servers fail every request the way `fetch` does without a network; nothing shows for it, and edits wait. Going online syncs them.
- **Fail Next Move.** The server refuses the next move of a reminder to another list, once. Sync Issues then opens with the target list's row. Moves inside a list and cards on a board aren't affected, and an offline move just waits.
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

- **Use Demo Server and the Demo menu.** Nextcloud… → Use Demo Server: the sheet waits a moment, then closes; the sample lists and boards appear at once beside the iPhone's own, with their conflicts (no half-made state shows first), and Home's ••• shows the Demo submenu nested inside it. Close Forgor Dev and reopen it: the demo is still connected, with your edits and the conflicts you left open, and nothing new was added.
- **Sign in** (the owner only, with an account they are ready to let Forgor write to). Nextcloud… → address → Sign In opens the server's own login page; after granting access the sheet closes, the account's lists and boards appear and the iPhone's own stay. Cancelling the browser leaves everything as it was.
- **Sign out: Keep and Remove.** Disconnect (or Sign Out) asks Remove from This iPhone / Keep on This iPhone, with how many lists and boards are on this iPhone. Keep after renaming a demo list: they stay as the iPhone's own, the renamed one with its new name, and Location rows disappear. Use Demo Server again: it is a new demo server, so the kept lists and boards stay on the iPhone (the renamed one keeps its name) and the sample lists and boards come in beside them, with a new set of conflicts. Remove while the seeded conflicts are open (their changes are unsent): a second alert asks Remove Anyway; Cancel keeps everything.
- **Location in both directions.** In List Settings and Board Settings a Location row shows only while connected. Move an iPhone list and a board with comments to the demo server: they appear there with their reminders, cards and comments. Move one back: "Move to This iPhone?" first; afterwards Location says On This iPhone, the item keeps every change, and Archive is gone from Board Settings. Offline the move to the iPhone waits: Go Online, and it leaves the server.
- **Sync Issues.** Use Demo Server on a fresh demo (Disconnect first if one is connected). Once the Nextcloud… sheet closes, Sync Issues opens by itself with one row per seeded conflict ([Demo conflicts](#demo-conflicts)), grouped without headers; the two text clashes show as "Plan a summer trip (copy)" in Reminders and "Draft the announcement (copy)" in Launch Plan's To do instead of rows, and opening Reminders and Launch Plan shows each one's notice. Home's ••• shows Resolve Issues (N) until they are answered. Answer each row and check the result where it lives: Mine and Cloud of the dates and names, Restore with My Edits brings Call dentist and the T-shirts card back, Delete Anyway and Keep Cloud Version, Move to and Keep in, Recreate List and Recreate Column, Keep on This iPhone for Book Club, Family Chores and Team Offsite, Keep List, Keep Column and Keep Board bring the deleted ones back with what the cloud added, Unarchive and Apply, Post as New Comment, Recreate Tag, and the Discard and Accept Deletion choices.
- **Editor gate.** The Nextcloud… sheet is open while the seeded conflicts arrive: Sync Issues opens only once it closes. **Later** closes it; Home's ••• → **Resolve Issues (N)** reopens it, also while Home's own list actions are disabled.
- **Warning triangles** on held rows: reminders in their list, cards on their board, and both in smart results and tag results.
- **Menu rows.** Each issue is one row; only its label opens the native menu. The menu starts with a header line saying what clashed, destructive options (Delete Anyway, Discard, Discard My Change…) are red, the chosen option shows a check (and the row's triangle turns into a check), and Copy Text sits in its own group below: tapping it copies and does nothing else (it never resolves or discards).
- **Fail Next Move and Hide a List.** Fail Next Move, then move a reminder to another list online: Sync Issues opens with that list (Some changes not accepted). Try Again sends the move, Discard My Change takes the reminder back. Hide a List: Home and smart results drop it at once, and it is back after a restart.

### Known gaps

- The + bubble can half-cover the (i) of the last row while typing (fixing it cost keyboard focus). Scroll to reach it.
- Smart lists do not scroll to an off-screen draft automatically. Scroll past long Overdue sections to focus it.
- Opening a menu with no field focused raised the keyboard on the simulator (also in Photos); confirm on the device.
- Polish to check on the device: the calendar's tint (Expo Go didn't show it), board heading hairlines and the initial position of newly created lists.
