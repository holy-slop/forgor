# Development

## Run in Expo Go

From a clean checkout with Node.js and npm installed, run

```sh
npm ci
npx expo start --go
```

Add `--tunnel` (and a fixed `--port` if you like) when the phone is not on the same network; see [Dev server and Fast Refresh](#dev-server-and-fast-refresh).

Open the QR code on an iPhone with a compatible Expo Go on the same network. It opens straight into Home on the iPhone's own store and needs no sign-in; Home's ••• → Nextcloud… → Use Demo Server syncs with a demo server kept on the phone, seeded with sample lists and boards.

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

## Checking on a phone

Device checks happen on the owner's iPhone: open Forgor in Expo Go on iOS 26+; it opens on the iPhone's own store and needs no account. Agents never sign it in to the real server (the app has no write guard); sync is checked with **Use Demo Server**. Record the screen, taps and actual result for any failure, and take screenshots only of the device's own data or the demo server. Things worth checking by hand because nothing else covers them:

- Native VoiceOver speech, Dynamic Type at the largest size, light and dark mode, 12/24-hour time, caret continuity and keyboard timing.
- Taps on multi-button rows (see [SwiftUI List rows](expo-ui.md#swiftui-list-rows)).
- Comment edit and delete, board and tag recolour, Move to column and the 401 flow were never covered by an automated or QA run.
- Card descriptions: open several cards, one after another, and edit and close a description; no DomWebView "Unable to find the view" error toast appears (the WebView mounts only once SwiftUI has placed its container, `DescriptionEditor.tsx`).
- Typing cards on a large board (a long column in the Columns view): Return on the last card opens the next row as promptly as Return on a card in the middle. A change renders only the columns it touched (`sameEntryFor`, `BoardSession`'s column views).
- Accounts, locations and Sync Issues: see the checklists below.
- Interop with tasks *created in the Nextcloud Tasks web app* is still proven only by fixtures modelled on the web's source. Pending on a real account: recurrence end dates ("ends on" day near midnight), whether the web still shows a repeat badge after the final occurrence, and tags containing an escaped comma.

### Demo menu

While the demo server is connected (Home's ••• → **Nextcloud…** → **Use Demo Server**), Home's ••• menu ends with a **Demo** submenu (`features/home/DemoMenu.tsx` over `data/demo/server.ts` and `data/demo/cloudEdits.ts`). Every item runs a sync pass after its change.

- **Go Offline / Go Online.** Offline, the demo's CalDAV and Deck servers fail every request the way `fetch` does without a network; nothing shows for it, and edits wait. Going online syncs them.
- **Simulate Cloud Edits.** Edits "another device" makes, aimed at your pending changes, so it needs some: **Go Offline**, edit, **Simulate Cloud Edits**, then **Go Online**. A reminder or card deleted here is edited in the cloud; one moved here is moved elsewhere; a changed date or link is changed differently; a changed title, notes or description is changed where you changed it (you get a "… (copy)"); any other change meets a cloud delete; of the lists and boards with changes left over, the first list is deleted in the cloud, the second turns read-only, and the first board is deleted. An alert says how many edits were made (offline: "Go online to see them arrive."). With nothing pending it adds a line to the first open reminder's notes and the first card's description, which merge with your next edits.
- **Fail Next Move.** The next move between lists fails once with server trouble. Use it online: an offline move just waits.
- **Hide a List.** A submenu of the demo server's lists. The chosen list leaves the server's listing at once, as if unshared elsewhere: the pass removes it from the iPhone, or, with unsent changes in it, asks in Sync Issues as deleted in the cloud. It stays hidden until the app restarts; then the server lists it again. Once every list is hidden, the submenu goes.

### Accounts, locations and Sync Issues on the phone

The demo server keeps its data across restarts until it is disconnected. In demo, check:

- **Use Demo Server and the Demo menu.** Nextcloud… → Use Demo Server: the sheet closes, the sample lists and boards appear beside the iPhone's own, and Home's ••• shows the Demo submenu nested inside it. Close Expo Go and reopen: the demo is still connected, with your edits.
- **Sign in** (the owner only, with an account they are ready to let Forgor write to). Nextcloud… → address → Sign In opens the server's own login page; after granting access the sheet closes, the account's lists and boards appear and the iPhone's own stay. Cancelling the browser leaves everything as it was.
- **Sign out: Keep and Remove.** Disconnect (or Sign Out) asks Remove from This iPhone / Keep on This iPhone, with how many lists and boards are on this iPhone. Keep after renaming a demo list: they stay as the iPhone's own, the renamed one with its new name, and Location rows disappear. Use Demo Server again: it is a new demo server, so the kept lists and boards stay on the iPhone (the renamed one keeps its name) and the sample lists and boards come in beside them. Remove with an unsent change (Go Offline, edit first): a second alert asks Remove Anyway; Cancel keeps everything.
- **Location in both directions.** In List Settings and Board Settings a Location row shows only while connected. Move an iPhone list and a board with comments to the demo server: they appear there with their reminders, cards and comments. Move one back: "Move to This iPhone?" first; afterwards Location says On This iPhone, the item keeps every change, and Archive is gone from Board Settings. Offline the move to the iPhone waits: Go Online, and it leaves the server.
- **Sync Issues.** Go Offline; in one list change a reminder's title, another's date and delete a third; rename another list; change one card's title and another's due date; Simulate Cloud Edits; Go Online. The sheet opens by itself with one row each for the date, the deleted reminder, the card's due date and the renamed list (deleted in the cloud), grouped without headers (the list last); the two title clashes show as "… (copy)" items instead of rows. Home's ••• shows Resolve Issues (N) until they are answered.
- **Editor gate.** Repeat with a title field focused, or a details, settings, card or Nextcloud… sheet open, when going online: the sheet waits until you close it. **Later** closes it; Home's ••• → **Resolve Issues (N)** reopens it, also while Home's own list actions are disabled.
- **Warning triangles** on held rows: reminders in their list, cards on their board, and both in smart results and tag results.
- **Menu rows.** Each issue is one row; only its label opens the native menu. The menu starts with a header line saying what clashed, destructive options (Delete Anyway, Discard, Discard My Change…) are red, the chosen option shows a check (and the row's triangle turns into a check), and Copy Text sits in its own group below: tapping it copies and does nothing else (it never resolves or discards).
- **Fail Next Move and Hide a List.** Fail Next Move, then move a reminder to another list online: the move goes through on a later pass by itself. Hide a List: Home and smart results drop it at once, and it is back after a restart.

### Known gaps

- The + bubble can half-cover the (i) of the last row while typing (fixing it cost keyboard focus). Scroll to reach it.
- Smart lists do not scroll to an off-screen draft automatically. Scroll past long Overdue sections to focus it.
- Expo Go does not forward the calendar tint. Opening a menu with no field focused raised the keyboard on the simulator (also in Photos); confirm on the device.
- Polish to check on the device: board heading hairlines and the initial position of newly created lists.
