# Development

## Run in Expo Go

From a clean checkout with Node.js and npm installed, run

```sh
npm ci
npx expo start --go
```

Add `--tunnel` (and a fixed `--port` if you like) when the phone is not on the same network; see [Dev server and Fast Refresh](#dev-server-and-fast-refresh).

Open the QR code on an iPhone with a compatible Expo Go on the same network, then choose **Try with sample data** or sign in (see [Signing in](features.md#signing-in)).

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

Device checks happen on the owner's iPhone: open Forgor in Expo Go on iOS 26+, choose **Try with sample data** and stay in demo. Record the screen, taps and actual result for any failure, and take screenshots only in demo. Things worth checking by hand because nothing else covers them:

- Native VoiceOver speech, Dynamic Type at the largest size, light and dark mode, 12/24-hour time, caret continuity and keyboard timing.
- Taps on multi-button rows (see [SwiftUI List rows](expo-ui.md#swiftui-list-rows)).
- Comment edit and delete, board and tag recolour, Move to column and the offline, 401 and 412 flows were never covered by an automated or QA run.
- Move Results/Dismiss (needs a failed move), List Unavailable and Home's kept-text notice (need a list to vanish while open) are covered only by Jest; demo cannot trigger them.
- Interop with tasks *created in the Nextcloud Tasks web app* is still proven only by fixtures modelled on the web's source. Pending on a real account: recurrence end dates ("ends on" day near midnight), whether the web still shows a repeat badge after the final occurrence, and tags containing an escaped comma.

### Known gaps

- Expo Go's DomWebView "Unable to find view" dev toast can cover the composer or the multi-select toolbar. Dismiss it.
- The + bubble can half-cover the (i) of the last row while typing (fixing it cost keyboard focus). Scroll to reach it.
- Smart lists do not scroll to an off-screen draft automatically. Scroll past long Overdue sections to focus it.
- Expo Go does not forward the calendar tint. Opening a menu with no field focused raised the keyboard on the simulator (also in Photos); confirm on the device.
- Polish to check on the device: board heading hairlines and the initial position of newly created lists.
