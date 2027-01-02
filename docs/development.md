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

## Android

Android runs as its own app and doesn't use Forgor Dev's launcher: a debug build loads its TypeScript from Metro directly. The scripts in `scripts/android/` build it and drive it on an emulator, on Debian x86_64 with KVM. Each script's header explains its details.

```sh
scripts/android/setup.sh                   # once: JDK 17, Android SDK and emulator in ~/Android (about 8 GB)
scripts/android/build.sh debug             # build/android/Forgor-debug.apk
scripts/android/emulator.sh start          # API 35; `start 24` for the oldest Android we support
scripts/android/emulator.sh install build/android/Forgor-debug.apk
npx expo start --port 8200                 # Metro, in this checkout, in another shell
scripts/android/ui.sh launch
scripts/android/ui.sh wait home-menu 60
scripts/android/ui.sh shot /tmp/forgor.png
scripts/android/emulator.sh stop
```

- **Builds.** Build again only after a change to native code, `app.json`, `app.config.js`, `assets/` or dependencies; everything else comes from Metro. The development client (`expo-dev-client`) is for iOS only: `expo.autolinking` in `package.json` keeps it, and every package it brings, out of all Android builds. With `APP_VARIANT=development` a build is called Forgor Dev and has a package name of its own, so it installs beside the released app; the scripts here work with the released name. A debug build contains x86_64 only. `build.sh release` contains the JavaScript and the three ABIs we ship, and is signed with the debug key; `FORGOR_ABIS=x86_64 scripts/android/build.sh release` is the quick one for the emulator. `android/` is generated by prebuild and ignored by git, so never edit it.
- **Memory.** Gradle and the emulator don't fit in 8 GB together. `build.sh` stops the emulator itself. `emulator.sh start` refuses while a build runs, and ends an idle Gradle daemon. The emulator runs in a systemd scope of its own (`systemctl --user status 'forgor-emulator-*'`), so that running out of memory ends only the emulator.
- **Signing in.** Never sign in to a real server. `npx tsx scripts/android/login-server.ts` is a stand-in for Login Flow v2; its header says how to use it. It speaks `http://`, which only a debug build accepts and only from `localhost` and `10.0.2.2` (`browserLogin.android.ts`). In release builds Android itself refuses cleartext too (`usesCleartextTraffic` in `app.json`; the debug manifest of Expo's template overrides it).
- **A clean device every time.** The first start of an API level takes about six minutes and saves a snapshot; later ones take seconds and return to that snapshot. `stop`, and so a build, therefore loses the installed app and its data. To test an update over an older version, install both APKs without stopping in between. A start that fails or is interrupted stops its emulator, and an unfinished snapshot is made again by the next one. To make the snapshot again yourself, or when resuming it keeps failing, stop the emulator and delete `~/.android/avd/forgor-35.*`.
- **Metro.** The emulator forwards the app's `localhost:8081` to port 8200, because 8199 belongs to the [dev server unit](#dev-server-unit). `FORGOR_METRO_PORT` changes the port; set it for `emulator.sh` and `ui.sh`.
- **`ui.sh`** finds elements by testID through `uiautomator dump`: `@expo/ui`'s `testID()` modifier and React Native's `testID` both arrive there as the resource id, in release builds too. It sees the window in front only, so while a dialog is open the screen behind it isn't found. A look-up takes about two seconds. System animations are off except while `ui.sh record` runs. `ui.sh text` types like a hardware keyboard, with Gboard open; to test Gboard's own suggestions and autocorrect, tap its keys with `adb shell input tap`.
- **Errors.** `~/Android/Sdk/platform-tools/adb logcat -d -s ReactNativeJS AndroidRuntime` shows JavaScript errors and crashes. The emulator's own log is `~/Android/emulator.log`.
- **Disk.** `df -h /` first. Beside the SDK, a first debug build takes about 5 GB, a release build 2.5 GB more, and the emulator's device 3 GB. The emulator refuses to start with less than about 2 GB free. `android/`, `node_modules/*/android/build` and `~/.gradle/caches` can always be deleted; the next build takes longer.

### Kotlin checks

The rules of `modules/forgor-compose` (dragging, swiping, titles, scrolling, the clock) have unit tests that need no emulator. Run them, and lint, after changing Kotlin or native configuration. A build must have generated `android/` first.

```sh
bash -c 'source scripts/android/env.sh; cd android; ./gradlew :forgor-compose:testDebugUnitTest'
bash -c 'source scripts/android/env.sh; cd android; ./gradlew :forgor-compose:lintDebug -PreactNativeArchitectures=x86_64'
```

`lintDebug` fails on calls that Android 7 (API 24) doesn't have. Without the last option it builds native code for four ABIs, which can fill the disk; with it, it still leaves 1.5 to 3 GB in `node_modules/*/android/build`. After updating `@expo/ui` go through [this list](compose-ui.md#after-an-update-of-expoui).

### Typing and dragging

`ui.sh text` is too tidy to find lost letters, and `ui.sh swipe` can't hold. Use `ADB=~/Android/Sdk/platform-tools/adb` by hand, with a release build, because a debug build is slower.

- **Fast typing.** Find the keys of Gboard on a screenshot and write all taps (`input tap x y`) into one script that runs on the device (`$ADB shell sh /data/local/tmp/keys.sh`), without pauses. That gives about 40 to 60 ms a key; taps sent one by one from the computer are far slower. Take the coordinates again after a change of font size.
- **Wait for the keyboard** to be on the screen: `$ADB shell dumpsys window InputMethod` says `isOnScreen=true`. Right after a cold start the keyboard loses letters in every app, so throw the first run away.
- **What to type.** Eight rows with Return between them; two-letter words, each with Return; Return, then Backspace on the empty row, then letters. Five runs each, and again with JavaScript held up for 400 ms to 1.5 s (a busy loop in a test build). Compare what is stored after leaving the list, not what the field shows.
- **Dragging.** `$ADB shell` with `input motionevent DOWN x y; sleep 0.8; input motionevent MOVE x y2` in about 14 steps, then `input motionevent UP x y2`, in one command. Change `x` too for another level, or hold it at the edge of the screen for another page. For a second finger, `adb root` and `sendevent` on the touch screen that `getevent -lp` names.
- **Ending the app from Recents.** `input keyevent APP_SWITCH`, then swipe the card up. What was typed must be there at the next start.
- **Titles in a dump.** A shown title has no text of its own in `uiautomator dump`; look for the content description "Edit <title>".

## Checks

```sh
npx jest
npm run typecheck
npx expo lint
scripts/leak-check.sh
```

Jest covers the model and codec, the local store and device metadata, the sync engine against the demo server's memory servers (lost responses, refusals, crash windows), the backend adapters and clients, the account connection, platform adapters, feature interactions, description rendering and script guards. Tests live beside their modules in `__tests__`. Write a failing test first for model and data changes. For device checks see [Checking on a phone](#checking-on-a-phone).

Run the leak check before pushing. It scans committed changes against local `origin/main`, commit messages and staged and unstaged changes. Missing local configuration skips the corresponding checks with a warning. UI checks use the device's own store or the demo server, never a real account; CI needs neither.

### Swift tests

The Swift code in `modules/native-drag/ios` has its own unit and UI tests in `modules/native-drag/ios-tests`: a small app that is really dragged and typed in, in an iPhone simulator with iOS 26 and one with iOS 27. They need a Mac, so they run on GitHub, and only when started by hand: **Actions → Drag tests → Run workflow** ([workflow](../.github/workflows/drag-tests.yml)). Choose the branch that has the change; otherwise GitHub tests `main`. Run them after a change to the Swift code and after an SDK update. They use no EAS minutes. GitHub often has no machine for iOS 27 ("The job was not acquired by Runner"); then rerun that job.

Jest can't run Swift code, and it has no real text field: where the caret is, which keys send an event and how a held key repeats it can't show. A Jest test that hands `''` to `onTextChange` takes for granted that Backspace sent something, which on the iPhone it may not. Tests that need the add-on's behaviour use the stand-in in `modules/native-drag/__mocks__`.

## CI

GitHub Actions only builds releases and Android test builds. Nothing runs Jest, tsc or lint on a push, so run the [checks](#checks) locally. CI never sees Nextcloud credentials.

### Releasing

Release one version at a time, and tag a commit on `main`, because the workflows run as they are in the tagged commit:

1. On an up-to-date `main`, run the [checks](#checks), `scripts/leak-check.sh` included.
2. `git tag v0.2.0`, then `git push origin v0.2.0`. Minor and patch must stay below 1000.
3. Wait for both workflows (`gh run list`), then confirm on GitHub that the release has its three files, `Forgor.ipa`, `altstore.json` and `Forgor.apk`, that it carries the **Latest** badge, and that the [source URL](https://github.com/holy-slop/forgor/releases/latest/download/altstore.json) opens and names the new version.

The [iOS](../.github/workflows/release-ios.yml) and [Android](../.github/workflows/release-android.yml) workflows build the tag at the same time and add their files to one GitHub Release: `Forgor.ipa` with `altstore.json`, and `Forgor.apk`. Don't create the release yourself: GitHub would mark it latest before `altstore.json` is there, and the AltStore source would stop working until it is. Edit the notes afterwards; a later run keeps them.

- **One release.** Both use `scripts/publish-release.sh`. Whichever comes first creates the release, not as the latest. Only the iPhone workflow marks it latest, after its upload, because AltStore reads `altstore.json` from the latest release. It doesn't if a higher version is latest already, so building an older tag again never takes AltStore back.
- **If one half fails**, the other is published all the same. Without the iPhone half, the previous release stays the latest. Open the failed run and choose **Re-run failed jobs**; if only publishing failed, that doesn't build again. To use a newer version of the workflow instead, choose **Run workflow** from `main` and enter the tag: it builds the tagged source, but publishes with the script from `main`. Files already in the release are replaced. Don't re-run a finished iPhone workflow without need: in the latest release `altstore.json` is deleted before the new one is uploaded, so AltStore's source is missing for a moment, or until a retry if the upload fails.
- **Drafts and prereleases.** The files are added to one that exists for the tag, with a warning, and the rest is up to you. Publish it, or mark it latest, only once `altstore.json` is in it.
- **Older tags.** Versions up to v0.1.1 have no Android app; the Android workflow says so and stops.

### iPhone builds

The iOS workflow builds Forgor for an iPhone on a GitHub-hosted Mac. It needs no Apple signing credentials.

In AltStore Classic or SideStore, open **Sources**, tap **+**, and paste the Forgor source URL. Install Forgor from the source on iOS 26 or later. You can also import the IPA directly into SideStore. With a free Apple Account, refresh the signing every seven days. The build bundles the app code and assets, so it launches without Metro. Before publishing, the workflow checks that it contains no development tools ([`scripts/check-release-app.sh`](../scripts/check-release-app.sh)). [Forgor source URL](https://github.com/holy-slop/forgor/releases/latest/download/altstore.json)

The release workflow sets the app version from the `vMAJOR.MINOR.PATCH` tag before Expo prebuild. It generates `altstore.json` from the unsigned IPA, checks that the IPA version matches the tag, and publishes both files together. The source URL follows the latest GitHub Release, and each manifest points to the icon from its own tag. [AltStore update instructions](https://faq.altstore.io/developers/updating-apps)

### Android builds and signing

The [Android workflow](../.github/workflows/release-android.yml) runs the Kotlin tests, builds `Forgor.apk` for the three ABIs, signs it with the release key and keeps it as a workflow artifact. It checks the APK's package, version, `versionCode`, ABIs and signing certificate, and that it holds no development tools and asks for no new permission ([`scripts/check-release-apk.sh`](../scripts/check-release-apk.sh)), and a separate job without the signing secrets publishes that same file.

For a test build, choose **Run workflow** without a tag. GitHub offers this only once the workflow is on `main`; any branch can be chosen then. It is never published: download `Forgor.apk` from the run's page. The artifact is the APK itself, not a zip, which `gh run download` may not expect; `gh api repos/holy-slop/forgor/actions/artifacts/<id>/zip > Forgor.apk` gets the file.

- **The key** is in `~/.config/forgor-android/` on the development machine; the README there says what each file is. It must be backed up: Android refuses an update signed with another key, so users would have to uninstall and lose what isn't synced. The workflow reads it from the repository secrets `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD`, and fails if one is missing. The certificate's SHA-256 in the workflow is public.
- **How it signs.** With `FORGOR_KEYSTORE` set during prebuild, `plugins/withReleaseSigning.js` makes Gradle's release build use that key, and Gradle takes the file and passwords from the environment. Without it, as in local builds, release builds use the debug key. Android won't install one over the other; uninstall first.
- **`versionCode`** is `major * 1,000,000 + minor * 1,000 + patch`, set from the tag by `scripts/lib/releaseVersion.ts`. A test build takes the version in `app.json` instead, which releases don't change. Never raise that above the last release, so that every later release can update a test build. The other way round, Android refuses a test build over a newer release; you would have to uninstall and lose what isn't synced, so try test builds on the emulator or a spare device.

### Installing the APK

Open `Forgor.apk` from the [latest release](https://github.com/holy-slop/forgor/releases/latest) on an Android phone (Android 7 or later) and allow the browser to install apps when Android asks. For updates use [Obtainium](https://github.com/ImranR98/Obtainium): add the app by the repository's address, `https://github.com/holy-slop/forgor`, and it finds the APK of each release. An update keeps the data, as long as it is signed with the same key and isn't older.

## Checking on a phone

iOS and Android have a checklist each; [Accounts, locations and Sync Issues](#accounts-locations-and-sync-issues-on-the-phone) applies to both.

### iPhone

Device checks happen on the owner's iPhone: open [Forgor Dev](#run-in-forgor-dev) on iOS 26+; it opens on the iPhone's own store and needs no account. Agents never sign it in to the real server (the app has no write guard); sync is checked with **Use Demo Server**. Record the screen, taps and actual result for any failure, and take screenshots only of the device's own data or the demo server. Things worth checking by hand because nothing else covers them:

- Native VoiceOver speech, Dynamic Type at the largest size, light and dark mode, 12/24-hour time, caret continuity and keyboard timing.
- Taps on multi-button rows (see [SwiftUI List rows](expo-ui.md#swiftui-list-rows)).
- **Backspace in an emptied title**: a reminder, a card in List view and in Columns, and a new row of each. Also with the key held for five seconds, and after cutting the whole title.
- Dragging in Forgor's own lists and boards, beside taps, swipes and scrolling, and Move Up and Move Down with VoiceOver. The [Swift tests](#swift-tests) drag in a small app of their own.
- Comment edit and delete, board and tag recolour, Move to column and the 401 flow were never covered by an automated or QA run.
- Card descriptions: open several cards, one after another; the raw Markdown shows until the rendered text is there. Tapping a description starts editing, and a tap elsewhere in the sheet renders the edit before Done.
- Typing cards on a large board (a long column in the Columns view): Return on the last card opens the next row as promptly as Return on a card in the middle. A change renders only the columns it touched (`sameEntryFor`, `BoardSession`'s column views).
- **Pasting lines** (from Notes and from a web page): 3 lines into a new, a middle and the last title, in a list, in Today and on a board. One row per line, the caret behind the last line, and the keyboard stays. Then into Add Subtask and Add Tag: on Android one entry per line. on iOS a single one, with spaces in a subtask and hyphens in a tag. 50 lines into a title: if the last row is far below the screen, the keyboard may close, but every line is there. Then with the text of a title selected, and in the middle of a word that autocorrect still underlines. Dictate two sentences with "new line" between them.
- **Text left in Add Tag and Add Subtask** without Return: Done adds it in a reminder's details, a card's details and Add Tags for selected reminders. In a card a new name opens New Tag first; after Add, Done saves everything. Cancel asks, and the swipe down is blocked. Also with a word that autocorrect still underlines, and with one typed in Japanese or Chinese that isn't confirmed.
- **Deleted elsewhere while open.** On the demo server, open Work, type a title, and hide or delete the list from elsewhere (on the phone alone: another app can't, so the owner does it on the web with their own list or board). The screen says "This list was deleted.", shows the typed title with Copy, and has nothing left that edits; the same on a board. Restored on the web and pulled to refresh, it works again.
- Accounts, locations and Sync Issues: see the checklists below.
- Interop with tasks *created in the Nextcloud Tasks web app* is still proven only by fixtures modelled on the web's source. Pending on a real account: recurrence end dates ("ends on" day near midnight), whether the web still shows a repeat badge after the final occurrence, and tags containing an escaped comma.

### Android phone

Install the APK. Agents use the emulator instead, and never sign in to the real server. The emulator can't show, or not reliably:

- **Touch.** Haptics when a drag starts and drops, how swiping and dragging feel, scrolling through a long list, dragging the hand of the clock.
- **Typing** with the keyboard you use, right after opening a list: several rows with Return, Backspace into the row above, autocorrect and swipe typing. No letter goes missing or lands in another row. Also paste a few lines with the keyboard's own clipboard, and tap Done with a word left in Add Tag and Add Subtask that is still underlined.
- **TalkBack.** Rows, their actions, the edited title, sheets, menus, and a card's description with its links.
- **Largest font size and dark mode**, also switched while a sheet is open: its draft stays.
- **Back** closes, in this order: menu or dialog, swiped row, sheet (it asks if something was changed), screen, app.
- **Recents.** Type a title, swipe the app away, and open it again: the title is there.
- **An old phone** (Android 7 or 8), if there is one: descriptions, sheets with text fields, the navigation bar.
- **Updating** over the last release keeps lists, account and view preferences.
- **Sign in** (the owner only): the whole login in the browser, switching to another app for a code on the way. After granting access and closing the page, Forgor connects by itself. The app password "Forgor (Android)" is in Nextcloud's security settings, and gone after Sign Out. Sign In Again works after deleting it there.

### Demo menu

While the demo server is connected (Home's ••• → **Nextcloud…** → **Use Demo Server**), Home's ••• menu ends with a **Demo** submenu (`features/home/DemoMenu.tsx` over `data/demo/server.ts`). Every item runs a sync pass after its change. The conflicts come with a fresh demo server ([Demo conflicts](#demo-conflicts)).

- **Go Offline / Go Online.** Offline, the demo's CalDAV and Deck servers fail every request the way `fetch` does without a network; nothing shows for it, and edits wait. Going online syncs them.
- **Fail Next Move.** The server refuses the next move of a reminder to another list, once. Sync Issues then opens with the target list's row. Moves inside a list and cards on a board aren't affected, and an offline move just waits.
- **Add Unseen Items.** Another app adds what Forgor doesn't show: a calendar event to the list Work (or the first list, when Work is gone), and to the first board (Launch Plan) an archived card with a comment and an attachment, an attachment, an assigned person and a start date on its first card, and a person it is shared with. Each tap adds more. The sample data has none of these (the seeded conflicts archive one card on Launch Plan), so lists can be deleted and moved until then.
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

- **Use Demo Server and the Demo menu.** Nextcloud… → Use Demo Server: the sheet waits a moment, then closes; the sample lists and boards appear at once beside the iPhone's own, with their conflicts (no half-made state shows first), and Home's ••• shows the Demo submenu nested inside it. Close the app and reopen it: the demo is still connected, with your edits and the conflicts you left open, and nothing new was added.
- **Sign in** (the owner only, with an account they are ready to let Forgor write to). Nextcloud… → address → Sign In opens the server's own login page; after granting access the sheet closes, the account's lists and boards appear and the iPhone's own stay. Cancelling leaves everything as it was: on the iPhone by closing the browser, on Android with Cancel in the sheet. There, closing the browser cancels nothing: the sheet goes on waiting until Cancel, Stop (it asks when you leave the sheet) or 20 minutes.
- **Sign out: Keep and Remove.** Disconnect (or Sign Out) asks Remove from This iPhone / Keep on This iPhone, with how many lists and boards are on this iPhone. Keep after renaming a demo list: they stay as the iPhone's own, the renamed one with its new name, and Location rows disappear. Use Demo Server again: it is a new demo server, so the kept lists and boards stay on the iPhone (the renamed one keeps its name) and the sample lists and boards come in beside them, with a new set of conflicts. Remove while the seeded conflicts are open (their changes are unsent): a second alert asks Remove Anyway; Cancel keeps everything.
- **Location in both directions.** In List Settings and Board Settings a Location row shows only while connected. Move an iPhone list and a board with comments to the demo server: they appear there with their reminders, cards and comments. Move one back: "Move to This iPhone?" first; afterwards Location says On This iPhone, the item keeps every change, and Archive is gone from Board Settings. Offline the move to the iPhone waits: Go Online, and it leaves the server.
- **Location of a new list or board.** While connected, New List and New Board show Location with the account preselected. Choose the iPhone: no question, and after Done List Settings says On This iPhone. Open New List again: the account is preselected. Type a name, change Location and check that the name and the keyboard stay as they are. On Android, swipe the sheet down after changing only Location: it asks.
- **A list that also holds events.** Demo → Add Unseen Items. Delete Work (Home's Edit mode, or its List Settings), and move it to the iPhone: both times the app says at once that it also holds events or journal entries (an alert for the move, a red text in List Settings for the delete), and nothing changes. Then Go Offline and delete it: it goes. Go Online: it comes back with all its reminders and in its group, and Sync Issues says why, with Keep List. The same for a move started offline.
- **A board with more than Forgor shows.** Demo → Add Unseen Items. Board Settings of Launch Plan → Location → On This iPhone: the question ends with "2 archived cards with any comments and assigned people, 2 attachments, the assigned people, and the start dates will be deleted. It’s shared with 1 person, who will lose it too." (one of the two is from the seeded conflicts). Cancel, Go Offline: the question says it can't check now; confirm and Go Online. Once Launch Plan's own issues in Sync Issues are answered, the move asks there and names them, with Delete Anyway and Keep It on Demo Server. Add Unseen Items before choosing Delete Anyway: it asks once more, for the new ones only.
- **Sync Issues.** Use Demo Server on a fresh demo (Disconnect first if one is connected). Once the Nextcloud… sheet closes, Sync Issues opens by itself with one row per seeded conflict ([Demo conflicts](#demo-conflicts)), grouped without headers; the two text clashes show as "Plan a summer trip (copy)" in Reminders and "Draft the announcement (copy)" in Launch Plan's To do instead of rows, and opening Reminders and Launch Plan shows each one's notice. Home's ••• shows Resolve Issues (N) until they are answered. Answer each row and check the result where it lives: Mine and Cloud of the dates and names, Restore with My Edits brings Call dentist and the T-shirts card back, Delete Anyway and Keep Cloud Version, Move to and Keep in, Recreate List and Recreate Column, Keep on This iPhone for Book Club, Family Chores and Team Offsite, Keep List, Keep Column and Keep Board bring the deleted ones back with what the cloud added, Unarchive and Apply, Post as New Comment, Recreate Tag, and the Discard and Accept Deletion choices.
- **Editor gate.** The Nextcloud… sheet is open while the seeded conflicts arrive: Sync Issues opens only once it closes. **Later** closes it; Home's ••• → **Resolve Issues (N)** reopens it, also while Home's own list actions are disabled.
- **Warning triangles** on held rows: reminders in their list, cards on their board, and both in smart results and tag results.
- **Menu rows.** Each issue is one row; only its label opens the native menu. The menu starts with a header line saying what clashed, destructive options (Delete Anyway, Discard, Discard My Change…) are red, the chosen option shows a check (and the row's triangle turns into a check), and Copy Text sits in its own group below: tapping it copies and does nothing else (it never resolves or discards).
- **Fail Next Move and Hide a List.** Fail Next Move, then move a reminder to another list online: Sync Issues opens with that list (Some changes not accepted). Try Again sends the move, Discard My Change takes the reminder back. Hide a List: Home and smart results drop it at once, and it is back after a restart.

### Known gaps

- (iOS) The + bubble can half-cover the (i) of the last row while typing (fixing it cost keyboard focus). Scroll to reach it.
- (iOS) Smart lists do not scroll to an off-screen draft automatically. Scroll past long Overdue sections to focus it.
- (iOS) Opening a menu with no field focused raised the keyboard on the simulator (also in Photos); confirm on the device.
- (iOS) Polish to check on the device: the calendar's tint (Expo Go didn't show it), board heading hairlines and the initial position of newly created lists.
