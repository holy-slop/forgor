# Android support: design

Status: approved by the owner on 2026-12-28.
"(owner)" marks what the owner decided; everything else is a proposal to correct.

## Intent

Forgor runs on Android with a real Jetpack Compose UI (owner), with the features the iPhone app has. Reordering and swiping are real gestures, written in a small Kotlin module, so Android ships as its own APK instead of running in Expo Go (owner). A version tag builds and releases that APK like the iPhone build (owner).

## Goals

- Every feature in [features.md](../../features.md) works on Android, including offline use, the demo server, sign-in and Sync Issues.
- The app looks and behaves like an Android app: Material 3, system Back, Android pickers, menus and sheets.
- One data layer. `src/model/` and `src/data/` stay shared and keep their rules (no UI or platform imports).
- The iPhone app looks and behaves exactly as before, and still runs in Expo Go.
- Pushing `vX.Y.Z` adds an installable, updatable `Forgor.apk` to the same GitHub Release as the IPA.

## Non-goals

- Google Play or F-Droid, app bundles, tablet layouts, widgets, notifications.
- Android in Expo Go: the Kotlin module can't load there.
- Drag to nest and drag between columns. iOS doesn't have them either; they stay possible later.
- Moving iOS off Expo Go or giving it the new gestures.

## What would make this a failure

- iOS regressions from sharing code.
- Losing typed text, or the keyboard closing and reopening between rows.
- An APK that can't update the previous one because its signature changed.
- A screen that silently shows nothing because it imported a SwiftUI component.

## Constraints

- Expo SDK 58, `@expo/ui` 58.2.1. Its Compose side has no swipe actions, drag reordering or navigation stack. It does have `LazyColumn`, `ModalBottomSheet`, `HorizontalPager`, `PullToRefreshBox`, `TopAppBar`, `DropdownMenu`, date and time pickers, text fields with UI-thread worklets, and `BackHandler`.
- React Native's defaults: minSdk 24 (Android 7), compileSdk 37, targetSdk 36, NDK 27.1, JDK 17.
- The repository is public. Neither the signing key nor Nextcloud data may enter it.
- The project rules in `AGENTS.md` hold: never sign in to the real server, demo server only, no EAS simulator sessions.
- The development machine has 4 cores, 8 GB of memory without swap and about 14 GB of free disk. An emulator and a Gradle build don't fit in memory together.

## Approaches

| Approach | Trade-off |
| --- | --- |
| **Compose screens beside the SwiftUI ones, with a Kotlin module for the gestures** (picked by the owner) | Native look and full gestures. A second set of view files to maintain, and Android needs an APK |
| Compose screens in Expo Go, no Kotlin | No build needed to try it, but reordering and row actions become menu entries |
| The cross-platform `@expo/ui` components for both systems | One set of views, but it lacks menus, swipes, reordering and scroll control, and would mean rebuilding the iOS screens |
| SwiftUI's component names reimplemented on Compose | Few screen changes, but fragile and it would look like an imitation of iOS |

The old `android-universal` branch used the cross-platform components on a prototype with sample data. We keep its findings, not its code:

- Compose reports an unfocused state before a new field gets focus. A blur counts only after a focus.
- The keyboard's Next action moves focus before JS hears about it.
- A header under the status bar can't be tapped, so insets are needed from the start.
- A new row must be scrolled into view before it can take focus.

## Structure

### View files

- A SwiftUI file `Foo.tsx` gets a sibling `Foo.android.tsx` with the same exports and props. Metro picks it on Android. Import paths don't change.
- The iOS file stays the plain `.tsx`, so TypeScript, Jest and the Node scripts resolve as today.
- `Root.tsx` is split: opening the workspace, the account connection and the route state become shared hooks, and each system renders them.
- Where an iOS screen holds logic (state, session wiring, confirm steps), that logic moves unchanged into a shared `useFoo.ts` hook next to it, and both views use it. This touches iOS files, but not their look or behaviour. The existing iOS tests must pass without changed expectations; only mock paths may change.
- Shared files that import SwiftUI today (`ui/theme.ts`, `ui/leading.ts`, `ui/returnKey.ts`) are split into a neutral part (colours, contrast, line editing) and a part per system.

### The Kotlin module

`modules/forgor-compose/`, a local Expo module with `platforms: ["android"]`, so iOS builds and Expo Go on the iPhone never see it. Only `.android.tsx` files import it. It depends on `expo-ui` and uses the same Compose versions. It contains two views, and small modifiers only where Expo has none (system bar insets are the known one).

**`ReorderableList`** replaces `LazyColumn` where rows can be dragged or need scroll control.

- It takes all row keys and renders the mounted children by key. It reports the visible window, JS mounts only the rows near it, and other rows keep their last measured height. The row being edited and the row being dragged always stay mounted.
- It can also hold fixed rows (heading, sections) that don't move.
- Long press, then drag. The row lifts, others make room, the list scrolls at its edges, and there is a haptic tick at the start. Rows can be marked as not draggable.
- `onMove(from, to)` fires once on drop, with SwiftUI's meaning (`to` is the index before removal), so `applyFlatMove` and the board and Home reorder code work unchanged. The dropped order stays on screen until JS confirms or rejects it.
- `scrollToKey(key)` brings a row into view, so a new row off screen can be edited. iOS can't do this today.

**`SwipeRow`** wraps a row and reveals actions.

- `start` and `end` lists of actions (label, icon, colour, callback), each side with or without a full swipe, matching the iOS table below.
- Only one row is open at a time. Scrolling, tapping elsewhere or Back closes it.
- Its actions are also TalkBack custom actions, and `ReorderableList` adds Move Up and Move Down, so nothing needs a gesture.

| Row | Swipe right | Swipe left |
| --- | --- | --- |
| Reminder | Indent, Outdent (no full swipe) | Delete (full swipe) |
| Card in List view | Mark Done (only on boards without a done column), Move to… (no full swipe) | Delete, Archive when the board is on the account (full swipe deletes) |
| Home's lists and groups, in Edit mode, not read-only | None | Delete (no full swipe) |

Where Delete asks first (cards, Home rows), the row springs back and the question decides. Directions swap in right-to-left layouts.

## Behaviour on Android

- **Navigation.** The route state is unchanged. Home stays mounted under an open screen, so its scroll position survives. Screens slide in and out. Back closes, in this order: an open menu or dialog, an open swipe row, a sheet (asking first when it has unsaved changes), search, multi-select or Home's Edit mode, title editing (saving the text), the screen. On Home it leaves the app.
- **Colours.** Material 3 seeded with the app's blue (`#007AFF`), light and dark, not the wallpaper colours. Inside a list or board its colour is the accent, as on iOS.
- **List look.** The owner's preferences carry over: tight rows without lines, a large coloured title that moves into the top bar on scroll, a + button bottom right in the list colour, a round completion control instead of a square checkbox, the 1.5 s delay before a completed row hides, and one ••• menu per screen (⋮ on Android).
- **Typing.** The rules in [behaviour-rules.md](../../behaviour-rules.md) and the keyboard section of [ui-preferences.md](../../ui-preferences.md) hold. Titles are multi-line fields that use the shared `useReturnKey` worklet: Return arrives as a newline that is removed before it is drawn, Backspace on an empty row works through the same placeholder character, and the old field stays until the new one has focus.
- **Sheets and dialogs.** `ModalBottomSheet`, fully expanded, with Cancel, title and Done. A sheet with unsaved changes can't be swiped away. Alerts are Material dialogs. Swift confirmation dialogs become dialogs with the same choices.
- **Dates.** Material calendar and time picker in the same collapsible Date and Time rows, following the device's 12 or 24-hour setting.
- **Boards.** List view, and Columns as a `HorizontalPager` with the same page dots and Jump control.
- **Descriptions.** The existing TipTap view in Expo's own WebView, hosted in Compose. Plain text shows until it has loaded.
- **Icons.** Material Symbols from `@expo/material-symbols`. The 30 list icons are stored on the server as SF Symbol names, so the stored value never changes; Android maps each name to a Material Symbol for display. An unknown name shows the default icon and is kept.
- **Sign-in.** Login Flow v2 in a Chrome Custom Tab, with its own Android version of `browserLogin`. Android can't tell the app that the tab was closed, and `expo-web-browser` can't close it, so the current code would fail there right after access is granted. On Android the account sheet shows "Waiting for your browser" with Cancel. Coming back to the app keeps waiting (for example after fetching a 2FA code); Cancel or 20 minutes ends it. After granting access the user closes the tab, and the sheet has already finished. The app password goes to SecureStore (Android Keystore) and is named "Forgor (Android)" on the server. Android blocks plain `http://`, so such an address is refused with a clear message.
- **Backup.** None (owner). `allowBackup` is off, and the lists, boards and app password are left out of Google backup and phone-to-phone transfer. What isn't on an account is lost with the phone; `docs/features.md` says so under limits.
- **Wording.** "This iPhone" becomes "This Device" on Android everywhere, including messages from `src/data/`. The word comes from one constant with an Android variant, which keeps `src/data/` free of platform imports. iOS text doesn't change.
- **App icon.** An adaptive icon made from `assets/icon.png`. The package name stays as already set in `app.json`.

## Release

A new `.github/workflows/release-android.yml` mirrors the iOS one:

- It runs on `v*` tags, and by hand for an existing tag. By hand without a tag it only builds, and keeps the APK as a workflow artifact for testing. GitHub offers manual runs only for workflows on `main`, so until the merge a push to the `android` branch builds the same test APK; that trigger goes before the merge.
- On an Ubuntu runner with JDK 17 it checks the tag format, sets the version, runs `expo prebuild --platform android` and a Gradle release build, then checks the APK's version, package and signing certificate before publishing.
- `versionCode` comes from the tag: `major * 1,000,000 + minor * 1,000 + patch`, so it always grows. Minor and patch must be below 1,000.
- One `Forgor.apk` for arm64, 32-bit ARM and x86_64. x86_64 makes the file larger, but the emulator then tests the exact file users get.

**Signing.** Android refuses unsigned APKs, and refuses an update signed with another key. I create one release key, store it and its passwords as GitHub Actions secrets, and keep the original in `~/.config/forgor-android/` on this machine. A config plugin points the Gradle release build at the key through environment variables. **The owner has to back that folder up**: if it is lost, users must uninstall, losing data that isn't synced, before they can install a newer version. The workflow fails without the secrets rather than using a debug key. The build job never runs for pull requests.

**One GitHub Release for both.** Today the iOS workflow creates the release, and AltStore reads `releases/latest/download/altstore.json`. The Android build may finish first, and a "latest" release without that file would break AltStore. So whichever workflow comes first creates the release, Android always with "not latest", and the iOS workflow marks it latest once `altstore.json` is uploaded. Both upload over an existing file, so a retry works. The release notes cover both files. A failed Android build never blocks iOS, or the other way round.

Users can install the APK by hand, or follow the GitHub repository in Obtainium for updates.

## Checking

- **Types.** A second TypeScript config that prefers `.android` files, so Android views are checked against each other. `npm run typecheck` runs both.
- **Jest.** Two projects, iOS and Android. Android tests are named `*.android.test.tsx` and drive the views through the same testIDs. Shared tests run once.
- **Import guard.** A test follows the imports from `App.tsx` for each system and fails if Android reaches `@expo/ui/swift-ui`, or iOS reaches `@expo/ui/jetpack-compose` or the Kotlin module.
- **Kotlin.** Unit tests for drop position, edge scrolling and swipe thresholds, kept as plain functions.
- **Emulator.** API 35 in Docker on this machine, on the demo server and the device's own store. A debug APK is built once per Kotlin change; everything else loads from Metro. If memory or disk isn't enough, a temporary workflow on the `android` branch does the same runs, and is deleted before the merge. Each part ends with a pass over its screens, with screenshots, in light and dark and at large text.
- **Sign-in.** Tested against a small local stand-in for Nextcloud's login endpoints. The real sign-in is checked by the owner, as on iOS.
- **Release build.** The APK the workflow builds is installed and checked on the emulator before the first tag, including an update over an older build that keeps its data.
- **Real phone.** The owner has no Android phone at hand and wants the first APK as close to final as possible (owner). So nothing waits for a phone, and the emulator covers what it can: typing with the on-screen keyboard (screen recordings checked frame by frame for the keyboard closing between rows), frame times while scrolling and dragging 500 rows, TalkBack labels and actions, large text, dark mode, rotation lock, process death and restart, and Android 7 besides API 35. Haptics, touch feel and speed on a real phone stay unchecked, and the release notes for the owner say so.
- **iPhone.** Sharing the screen logic changes iOS files, and Jest can't show how the result looks or feels. The owner checks the `android` branch in Expo Go before the merge.

No emulator tests stay in CI, in line with the owner's earlier removal of simulator CI.

## Order

All work stays on the `android` branch and merges into `main` once, after part 7 and the owner's iPhone check, so iPhone releases from `main` are unaffected meanwhile. Each part ends with a working app and passing checks.

1. Build setup, the Kotlin module, the shared parts and the import guard. A trial of the riskiest pieces on the emulator: Return between rows, dragging with 500 rows, swiping, and the WebView inside a sheet. The signing key and the test build of the workflow come here too. If a piece fails and has no equally good replacement, I stop and report before building on it.
2. Home and task lists.
3. Task details, search, multi-select and list settings.
4. Smart lists and tags.
5. Boards and cards.
6. Account, sign-in and Sync Issues.
7. A full pass over every feature on the release APK with fixes, publishing to GitHub Releases, docs, and removal of this document and its plan.

## Documentation

`AGENTS.md` and `docs/` change where they say iOS-only or Expo Go only: "no custom native code" becomes "none on iOS; Android's lives in `modules/forgor-compose`". A new `docs/compose-ui.md` collects the Compose findings, and `docs/development.md` gets the Android build, emulator, signing and release steps. `README.md` isn't touched.

## Left to the builder

File and prop names inside the module, animation curves, exact Material Symbols, spacing in Compose units, how much of each screen's logic moves into its hook, and the emulator image.
