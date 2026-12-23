Forgor v1 targets iOS 26+ in Expo Go with Expo SDK 58 and SwiftUI through `@expo/ui`. See [HANDOFF.md](HANDOFF.md).


## Expo has changed — do not trust your training data

Expo ships breaking changes every SDK release. APIs you remember are likely renamed, moved, or removed. Before writing any code that touches an Expo, EAS, or React Native API:

1. Read the major version of the `expo` package in `package.json`.
2. Fetch the matching versioned docs: `https://docs.expo.dev/versions/v<major>.0.0/`
3. For anything else, fetch https://docs.expo.dev/llms.txt — an index of all Expo docs with corrections to common LLM misconceptions. Follow its links to the specific page you need; never answer from memory.

## Commands

Use `bunx` instead of `npx` if the project uses bun (`bun.lock` present).

```bash
npx expo install <package>  # ALWAYS use instead of npm/yarn/pnpm/bun add — resolves SDK-compatible versions
npx expo start --go              # start the dev server
npx expo lint               # lint
npx tsc --noEmit            # typecheck
npx expo-doctor             # diagnose dependency and config issues
npx expo install --fix      # fix incompatible package versions
```

Run lint and typecheck before declaring any task done.

## Navigation

- **Decided: navigation is `@expo/ui`'s `NavigationStack`** (`@expo/ui/swift-ui`: `NavigationStack`, `NavigationLink`, `NavigationDestination`), not Expo Router. Do not add Expo Router or create `src/app/`.
- The stack lives in `src/Root.tsx`: Home opens lists (`tasks:`), smart results (`smart:`) and boards (`deck:`). Boards and smart results open a card in a details sheet (`CardDetailsSheet`) over the current screen; there is no `card:` or `description` route. Search stays on Home.
- Docs: https://docs.expo.dev/versions/v58.0.0/sdk/ui/swift-ui/navigationstack/

## Expo Go and CI

Keep native configuration in `app.json` and config plugins. Never hand-edit generated native projects. Stay within Expo Go's bundled native capabilities. See [CI](HANDOFF.md#ci) for EAS Workflows. Use `npx eas-cli@latest <command>` for EAS CLI.
For editor checks start Metro from a checkout containing the dependencies. An external `node_modules` symlink can break development loading of Expo DOM components even when Jest passes.

## Project rules (Forgor)

Forgor is an Apple-Reminders-style iOS app for Nextcloud (CalDAV task lists + Deck). It runs in **Expo Go**: no custom native code. See `README.md` for the layout and how to run things.

- **Layout.** `src/model/` (pure task model and VTODO codec), `src/data/` (Nextcloud clients, account runtime and store, list and board controllers, local metadata and demo stores), `src/platform/` (Keychain, SQLite and link opening), `src/features/<area>/` (auth, Home, tasks, smart views and Deck including the TipTap DOM editor), `src/ui/` (shared theme and components), `src/Root.tsx`. Tests sit next to their modules in `__tests__/`.
- **Purity.** `src/model/` and `src/data/` have **no UI or platform imports** (no React, React Native, `@expo/ui`, `expo-*`): the Node scripts in `scripts/` run them. Platform code goes in `src/platform/`.
- **TDD for `src/model/` and `src/data/`:** write the failing test first.
- **Product rules:** no flag and no priority (the codec leaves an existing `PRIORITY` untouched); interop with the Nextcloud Tasks web app (`RELATED-TO;RELTYPE=PARENT`, `X-APPLE-SORT-ORDER`, unknown properties survive round trips).
- **Secrets.** Never put the Nextcloud server URL/host, credentials, tokens, tunnel URLs or personal data in commits, logs, reports, screenshots or CI. Credentials live only in `~/.config/nc-tasks-spike/`. Run `scripts/leak-check.sh` before every `git push`. Never send Nextcloud credentials to Expo/EAS/CI.
- **Sign-in** is only via Nextcloud Login Flow v2; never ask for or handle a main password.
- **Server writes** only from `scripts/` and only through `scripts/lib/testScope.ts` for CalDAV and `scripts/lib/deckScope.ts` for Deck. Allowed targets include only the list "Spike Test", a Deck board "Spike Test", and throwaway lists/boards/columns whose name starts with "Spike Test" (deleted again by the script). Everything else on the server is read-only for agents. The app itself has no write guard, so never sign the app in to the real server.
- **Testing the app:** use demo mode ("Try with sample data") only. **Never start EAS cloud simulator sessions** (`eas simulator:*`, `e2e/demo-smoke.sh`, `e2e/run-flows.sh`, `.eas/workflows/e2e-ios.yml`): the plan's simulator minutes are used up. Check e2e flows statically against the testIDs in `src/`; the owner tests on the phone through Expo Go.
- **Checks before you report done:** `npx jest`, `npx tsc --noEmit`, `npx expo lint`.
- **`@expo/ui` quirks** (Button testIDs reach the accessibility tree, Text testIDs don't; `listRowInsets` zeroes unset edges; a `ContextMenu` around a row disables `onMove`; …) are collected in `docs/spikes/PLANNER_HANDOFF.md` §5. Read §4 (the user's UI preferences) and §5 before UI work.
