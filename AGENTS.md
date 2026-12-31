Forgor is an Apple-Reminders-style app for Nextcloud (CalDAV task lists + Deck), for iOS and Android, on Expo SDK 58 with native views through `@expo/ui`:

- **iOS 26 or later:** SwiftUI, plus one small Swift add-on, `modules/native-drag`. Development happens in its own app, Forgor Dev.
- **Android 7 (API 24) or later:** Jetpack Compose, with our own Kotlin module, `modules/forgor-compose`, as an APK.

Neither runs in Expo Go.

## Documentation

**Do not update `README.md`.** It stays a short description of the project. Put anything technical in `docs/` and link it from the index below, so this file stays an index plus the rules every task needs.

| Doc | Read it when |
| --- | --- |
| [docs/features.md](docs/features.md) | You need what the app does, its product rules, signing in, or its limits and deferred features |
| [docs/architecture.md](docs/architecture.md) | You need the code map, data flow, domain model, sync engine and adapters, library choices or local storage |
| [docs/development.md](docs/development.md) | You run or build the app (Forgor Dev, Android emulator), use the dev server unit, checks or CI, release, or prepare a phone check |
| [docs/behaviour-rules.md](docs/behaviour-rules.md) | **Before changing** dates, drafts, details sheets, sorting, multi-select, Clear, local metadata, rich text or recovery |
| [docs/conflicts.md](docs/conflicts.md) | **Before changing** sync merges or conflicts: the conflict catalogue (`#N` in code comments) and the numbered decisions |
| [docs/ui-preferences.md](docs/ui-preferences.md) | **Before UI work**: the owner's preferences for rows, keyboard, menus, Home, tags and Deck |
| [docs/expo-ui.md](docs/expo-ui.md) | **Before UI work on iOS**: SwiftUI List row buttons, `@expo/ui` quirks and techniques, and the Swift add-on |
| [docs/compose-ui.md](docs/compose-ui.md) | **Before UI work on Android**, changes to `modules/forgor-compose`, or an update of `@expo/ui`: Compose quirks, causes and rules |
| [docs/live-scripts.md](docs/live-scripts.md) | Anything touching `npm run nc:*` or the real server |
| [docs/nextcloud-api.md](docs/nextcloud-api.md) | Wire formats and the client recovery policy |
| [src/model/CONTRACT.md](src/model/CONTRACT.md) | The model's exact semantics |
| [docs/backlog.md](docs/backlog.md) | Planned refactors and known faults |

## Expo has changed — do not trust your training data

Expo ships breaking changes every SDK release. APIs you remember are likely renamed, moved, or removed. Before writing any code that touches an Expo, EAS, or React Native API:

1. Read the major version of the `expo` package in `package.json`.
2. Fetch the matching versioned docs: `https://docs.expo.dev/versions/v<major>.0.0/`
3. For anything else, fetch https://docs.expo.dev/llms.txt — an index of all Expo docs with corrections to common LLM misconceptions. Follow its links to the specific page you need; never answer from memory.

## Commands

Use `bunx` instead of `npx` if the project uses bun (`bun.lock` present).

```bash
npx expo install <package>  # ALWAYS use instead of npm/yarn/pnpm/bun add — resolves SDK-compatible versions
npm run dev                 # start the dev server for Forgor Dev (iOS)
scripts/android/build.sh debug   # build the Android app (see docs/development.md)
npx expo lint               # lint
npm run typecheck           # typecheck (iOS and Android)
npx expo-doctor             # diagnose dependency and config issues
npx expo install --fix      # fix incompatible package versions
```

Run lint and typecheck before declaring any task done.

## Navigation

- **Decided: no Expo Router.** Do not add it or create `src/app/`. On iOS navigation is `@expo/ui`'s `NavigationStack` (`@expo/ui/swift-ui`: `NavigationStack`, `NavigationLink`, `NavigationDestination`). `@expo/ui` has nothing like it for Compose, so on Android `src/Root.android.tsx` slides the open screen in over Home and handles Back (`src/ui/useBack.android.ts`).
- The stack lives in `src/Root.tsx`, and both systems have the same routes: Home opens lists (`tasks:`), smart results (`smart:`) and boards (`deck:`). Boards and smart results open a card in a details sheet (`CardDetailsSheet`) over the current screen; there is no `card:` or `description` route. Search stays on Home.
- Docs (iOS): https://docs.expo.dev/versions/v58.0.0/sdk/ui/swift-ui/navigationstack/

## Native code and CI

Keep native configuration in `app.json`, `app.config.js` and config plugins (`plugins/`). Never hand-edit generated native projects (`ios/`, `android/`). Custom native code lives only in our two modules: Swift in `modules/native-drag`, Kotlin in `modules/forgor-compose`. Changing the Swift code, or adding a package with native code, means the owner has to install a new Forgor Dev, so solve it in TypeScript where that works. `expo-dev-client` is for iOS only: Android doesn't link it (`expo.autolinking` in `package.json`). See [CI](docs/development.md#ci) for the builds on GitHub Actions; nothing runs on EAS.
Start Metro from a checkout containing the dependencies (see [Run in Forgor Dev](docs/development.md#run-in-forgor-dev)).

## Project rules (Forgor)

- **Layout.** `src/model/` (pure task model and VTODO codec), `src/data/` (the local store with its list and board sessions in `store/`, the `Workspace` in `workspace.ts`, the account connection in `account/`, the sync engine in `engine/`, the backend adapters in `backends/`, device metadata in `local/`, persistence, conflicts and the scheduler in `sync/`, the CalDAV and Deck clients, and the demo server in `demo/`), `src/platform/` (SecureStore, the SQLite stores, removal of earlier versions' data, network and app state, clipboard and link opening), `src/features/<area>/` (the Nextcloud… sheet, auth, Sync Issues, Home, tasks, smart views and Deck including the TipTap DOM editor), `src/ui/` (shared theme and components), `src/Root.tsx`, `modules/native-drag/` (the Swift add-on with its TypeScript interface) and `modules/forgor-compose/` (the Kotlin views Compose or `@expo/ui` lacks). Tests sit next to their modules in `__tests__/`; the Swift add-on's own tests are in its `ios-tests/`.
- **Two systems, one set of names.** An Android view is `Foo.android.tsx` beside iOS's `Foo.tsx`, with the same exports, props and testIDs. What both do goes in a hook (`useFoo.ts`) that imports neither UI. `src/__tests__/platformImports.test.ts` fails when SwiftUI or the Swift add-on gets into the Android bundle, or Compose into iOS's. Change both views, or say in [Features](docs/features.md#android) what differs.
- **Purity.** `src/model/` and `src/data/` have **no UI or platform imports** (no React, React Native, `@expo/ui`, `expo-*`, `modules/`): the Node scripts in `scripts/` run them against the real server, so the integration checks exercise the app's own codec, engine and adapters. Platform code goes in `src/platform/`.
- **TDD for `src/model/` and `src/data/`:** write the failing test first.
- **Product rules:** no flag and no priority (the codec leaves an existing `PRIORITY` untouched; mapping every nonzero priority to a flag lost information on edit); interop with the Nextcloud Tasks web app (`RELATED-TO;RELTYPE=PARENT`, `X-APPLE-SORT-ORDER`, unknown properties survive round trips). Groups, custom smart lists and view preferences stay on the device because Nextcloud has nowhere to store them.
- **Secrets.** Never put the Nextcloud server URL/host, credentials, tokens, tunnel URLs or personal data in commits, logs, reports, screenshots or CI. Crop the address bar from screenshots of the web apps. Credentials live only in `~/.config/nc-tasks-spike/`. Run `scripts/leak-check.sh` before every `git push`: diffs, file names and commit messages can all disclose secrets. Never send Nextcloud credentials to Expo/EAS/CI.
- **Sign-in** is only via Nextcloud Login Flow v2; never ask for or handle a main password.
- **Server writes** only from `scripts/` and only through `scripts/lib/testScope.ts` for CalDAV and `scripts/lib/deckScope.ts` for Deck. Allowed targets include only the list "Spike Test", a Deck board "Spike Test", and throwaway lists/boards/columns whose name starts with "Spike Test" (deleted again by the script). Everything else on the server is read-only for agents. The app itself has no write guard, so never sign the app in to the real server. See [Live scripts](docs/live-scripts.md).
- **Testing the app:** test on the device's own store or with Use Demo Server, and never sign the app in to the real server. **Never start EAS cloud simulator sessions** (`eas simulator:*`): the plan's simulator minutes are used up. For Android use the local emulator (`scripts/android/`), with the device's own store or the demo server only. Unit tests cover the UI through the testIDs in `src/`, the Swift add-on has [its own tests](docs/development.md#swift-tests) on GitHub Actions, and the owner tests on the phone: iOS in Forgor Dev, Android with the APK.
- **Checks before you report done:** `npx jest` (its projects `ios` and `android`; `--selectProjects android` runs one), `npm run typecheck` (both systems), `npx expo lint`. After changing Kotlin or native configuration (`app.json`, `plugins/`, the module's Gradle file) also the module's Kotlin tests and `lintDebug` ([Kotlin checks](docs/development.md#kotlin-checks)).
- **Before UI work** read [UI preferences](docs/ui-preferences.md) and, for the system you change, [SwiftUI and `@expo/ui`](docs/expo-ui.md) or [Compose and `@expo/ui`](docs/compose-ui.md).
- **Before changing editing, dates, sync or recovery** read [Behaviour rules](docs/behaviour-rules.md).
