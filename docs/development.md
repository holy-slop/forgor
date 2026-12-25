# Development

## Run in Expo Go

From a clean checkout with Node.js and npm installed, run

```sh
npm ci
npx expo start --go
```

Add `--tunnel` (and a fixed `--port` if you like) when the phone is not on the same network; see [Dev server and Fast Refresh](#dev-server-and-fast-refresh).

Open the QR code on an iPhone with a compatible Expo Go on the same network. This build runs device-only: it opens straight into Home on the iPhone's own store and needs no sign-in.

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

Jest covers the model and codec, clients and recovery, demo stores, platform adapters, feature interactions, description rendering and script guards. Tests live beside their modules in `__tests__`. Write a failing test first for model and data changes. For device checks see [Checking on a phone](#checking-on-a-phone).

Run the leak check before pushing. It scans committed changes against local `origin/main`, commit messages and staged and unstaged changes. Missing local configuration skips the corresponding checks with a warning. Use sample data for UI checks and CI.

## CI

EAS Workflows run `.eas/workflows/checks.yml` (Jest, tsc, lint on a Linux worker) on every push and on pull requests targeting main. CI never sees Nextcloud credentials.

**Link EAS Workflows once.** In the Expo dashboard, open the project → GitHub, install the Expo GitHub app, connect the repository and set the base directory if needed. Verify a `checks.yml` run appears on the next push.

## Checking on a phone

Device checks happen on the owner's iPhone: open Forgor in Expo Go on iOS 26+; it runs device-only on the iPhone's own store, with no sign-in. Never sign it in to the real server. Record the screen, taps and actual result for any failure, and take screenshots only of the device-only app. Things worth checking by hand because nothing else covers them:

- Native VoiceOver speech, Dynamic Type at the largest size, light and dark mode, 12/24-hour time, caret continuity and keyboard timing.
- Taps on multi-button rows (see [SwiftUI List rows](expo-ui.md#swiftui-list-rows)).
- Comment edit and delete, board and tag recolour, Move to column and the 401 flow were never covered by an automated or QA run.
- Offline sync and conflicts: see the checklist below.
- Interop with tasks *created in the Nextcloud Tasks web app* is still proven only by fixtures modelled on the web's source. Pending on a real account: recurrence end dates ("ends on" day near midnight), whether the web still shows a repeat badge after the final occurrence, and tags containing an escaped comma.

### Demo menu

In demo mode Home's ••• menu ends with a **Demo** submenu (`features/home/DemoMenu.tsx` over `data/demo/faults.ts`). It is not shown for a real account.

- **Go Offline / Go Online.** Offline, the in-memory CalDAV and Deck servers fail every request the way `fetch` does without a network, and the demo's connectivity says offline. Going online runs a sync pass.
- **Simulate Cloud Edits.** Edits "another device" makes, aimed at your pending changes so each kind of conflict can be produced: the first pending reminder is changed where you changed it (overlapping title words or notes lines, another date or URL; any change if you deleted it), the second is deleted and the third rescheduled; the first edited card's description (or title) is changed where you changed it, the first moved card is moved to another column, the second moved card's target column is deleted and the second edited card is archived. With nothing pending it adds a line to the first open reminder's notes and the first card's description, which merge with your next edits. An alert says what changed; while offline the edits arrive when you go online.
- **Fail Next Move.** The next move to another list fails once with server trouble, for Move Results and Retry Move. Use it online: an offline move is queued instead.
- **Hide a List.** Hides the first list after 10 seconds, so there is time to open it and start typing: the list turns into List Unavailable and the typed title is kept for Copy or Discard. Pull to refresh on Home lists it again.

### Offline and conflicts on the phone

Leaving the demo discards its data, so restart survival can't be checked in demo (Jest covers it). In demo, check:

- **Status line.** Go Offline, then edit: Home, the list, smart results and a board show "Offline · N changes waiting" (just "Offline" with nothing waiting), N follows each edit and no error banner appears. Go Online: the line goes and the changes sync.
- **Conflicts on Go Online.** Offline, edit the titles of three reminders, the descriptions of two cards, and move two other cards to different columns; Simulate Cloud Edits; Go Online. The editor opens with one section per conflict (an overlapping title, a reminder deleted in the cloud, an overlapping description, a card archived in the cloud, a move clash, a column gone); the rescheduled reminder merges on its own.
- **Editor gate.** Repeat with a title field focused, or a details, settings or card sheet open, when going online: the editor waits until you close it. **Later** closes the editor; Home's ••• → **Resolve Conflicts (N)** reopens it, also while Home's own list actions are disabled.
- **Warning triangles** on held rows: reminders in their list, cards on their board, and both in smart results and tag results.
- **Pickers.** The segmented Mine/Cloud picker starts with no selection and takes the first tap; the inline option picker (Restore with My Edits, Delete Anyway, Recreate List…) starts unselected inside the sheet's Form. A text conflict shows Mine/Cloud/Both per change and the result field regenerates until edited by hand.
- **Copy rows.** Copy is a borderless button beside the text: tapping it copies and does nothing else (it never resolves or discards).
- **Demo menu.** The Demo submenu opens nested inside Home's •••. Hide a List takes 10 seconds; Fail Next Move shows Move Results and Retry Move.

### Known gaps

- Expo Go's DomWebView "Unable to find view" dev toast can cover the composer or the multi-select toolbar. Dismiss it.
- The + bubble can half-cover the (i) of the last row while typing (fixing it cost keyboard focus). Scroll to reach it.
- Smart lists do not scroll to an off-screen draft automatically. Scroll past long Overdue sections to focus it.
- Expo Go does not forward the calendar tint. Opening a menu with no field focused raised the keyboard on the simulator (also in Photos); confirm on the device.
- Polish to check on the device: board heading hairlines and the initial position of newly created lists.
