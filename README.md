# Forgor

An Apple-Reminders-style iOS app for **Nextcloud**: your CalDAV task lists (the ones the Nextcloud
Tasks web app shows) with nested tasks, plus your **Nextcloud Deck** boards. Built with Expo SDK 58
and `@expo/ui` (native SwiftUI views), iOS 26 and later. It runs in **Expo Go**: no custom native
code.

Sign-in uses Nextcloud's Login Flow v2: you sign in on your own server's page and the app only ever
receives an app password (stored in the iOS Keychain), which you can revoke under Settings →
Security. There is also a **demo mode** ("Try with sample data") that needs no server.

v1 is being built. Today the app lists your task lists and Deck boards, and edits tasks: add (+
bubble, Return for the next row), rename, complete, delete, indent/outdent (swipe right), reorder
(drag), Show Completed, pull to refresh. Deck boards are read-only lists for now.

## Run it

```bash
npm ci
npx expo start            # opens in Expo Go
npx expo start --tunnel   # when the phone is not on the same network
```

Open the project in Expo Go (scan the QR code, or Expo Go's "Development servers" list when signed
in to the same Expo account), then tap **Try with sample data** for the demo, or **Sign in with
Nextcloud**.

For the Expo MCP's local mode, start the dev server with `EXPO_UNSTABLE_MCP_SERVER=1`. Over a
tunnel, Fast Refresh only works when the project is opened through `exps://` or Expo Go's
Development servers list (see `docs/spikes/PLANNER_HANDOFF.md` §5).

## Checks

```bash
npx jest            # model, VTODO codec, sync controller, demo mode, script guard
npx tsc --noEmit
npx expo lint
```

CI runs on Expo Workflows: `.eas/workflows/checks.yml` (the three checks, on every push) and
`.eas/workflows/e2e-ios.yml` (an iOS Simulator build plus `e2e/demo-smoke.sh` in demo mode on Expo
Simulators; by hand for now: `npx eas-cli@latest workflow:run .eas/workflows/e2e-ios.yml`). CI
never gets Nextcloud credentials.

The same smoke test runs through Expo Go on Expo Simulators (each session costs money; always stop
it):

```bash
npx expo start --tunnel
eas simulator:start --platform ios --type agent-device --expo-go --open-url exp://<tunnel host> --max-idle-time-minutes 5
E2E_OPEN_URL=exp://<tunnel host> e2e/demo-smoke.sh host.exp.Exponent
eas simulator:stop && rm -f .env.eas-simulator
```

## Real-server scripts (`npm run nc:*`)

The Node scripts run the app's own data code (`src/model`, `src/data`) against a real Nextcloud.
The server address and credentials live **outside the repo** in `~/.config/nc-tasks-spike/`
(`config.json` with `{"server": "https://…"}`, `credentials.json` written by `nc:login`, mode 0600;
`NC_SPIKE_CONFIG_DIR` overrides the directory).

| Script | What it does |
|---|---|
| `npm run nc:login` | Login Flow v2 for the scripts: open the printed URL, grant access; saves the app password ("Forgor scripts (Node)"). |
| `npm run nc:setup` | Lists the task lists by name. `-- --create` creates the "Spike Test" list if it is missing. |
| `npm run nc:integration` | Create, reorder, edit, indent, complete, conflict (412) and delete in "Spike Test", each checked with a fresh REPORT; removes everything it created. |
| `npm run nc:fixtures` | Saves the raw `.ics` of every task in "Spike Test" to `src/model/__tests__/fixtures/nextcloud/` (refuses resources that mention the host or login name). |

**Safety scope.** The app has no write guard: it writes to every list. The scripts do: every store
they use is wrapped by `scripts/lib/testScope.ts`, which refuses any write (before the request)
unless the target is the list "Spike Test" or a throwaway list/board/column whose name starts with
"Spike Test" (which the script deletes again). Only the name the server reports counts (a list
without one never qualifies), and target URLs with a query or fragment are refused. Everything else on the server is read-only for
scripts and for the agents that run them.

**Before every `git push`**, run `scripts/leak-check.sh`. It fails (exit 1) if the server host,
the app password or the login name appears in what the push would publish, in the staged or
unstaged diff, in file names or in the new commit messages, and exits 2 if it cannot run (bad
config, unknown base ref). It never prints a secret, the base ref or commit ids. The only
exemption: the login name inside the values of `expo.owner`, `expo.ios.bundleIdentifier` and
`expo.android.package` in `app.json` (the public ids the user chose). Anywhere else it fails, so
refer to the bundle id by reading `app.json` (as `.eas/workflows/e2e-ios.yml` does).

## Layout

```
App.tsx, index.ts           entry (registers src/Root)
src/
  Root.tsx                  session (signed out / demo / Nextcloud) and the NavigationStack
  model/                    pure TypeScript: Task tree, flattening, reducer, VTODO codec, due dates
                            (spec: src/model/CONTRACT.md)
  data/                     Nextcloud access and sync, no UI or platform imports
    account.ts, loginFlow.ts, config.ts
    caldav/                 client.ts (connection), collections.ts (task lists), objects.ts (tasks)
    deck/                   Deck REST client
    taskListController.ts   one list: reducer → dirty diff → sequential writes, 412 handling
    memoryStore.ts          in-memory CalDAV collection (demo mode, tests)
    demo/                   demo mode: sample data and its store
  platform/                 Keychain storage of the account (expo-secure-store)
  features/
    auth/                   Login screen
    home/                   My Lists / My Decks
    tasks/                  list screen, rows, the inline title editor and their hooks
    deck/                   Deck board screen
  ui/                       shared look: theme.ts (colours, row chrome), components/
scripts/                    nc:* scripts, lib/testScope.ts (write guard), leak-check.sh
e2e/demo-smoke.sh           demo-mode smoke test (agent-device on Expo Simulators)
docs/spikes/                spike reports, the planner handoff, the decisions log
```

`src/model` and `src/data` must stay free of UI and platform imports, because the Node scripts run
them. Navigation is `@expo/ui`'s `NavigationStack`, not Expo Router (`src/app/` stays unused).
More rules for contributors and agents: `AGENTS.md`.

## Known interop notes

- **Order shows in the web app only in Manual sort.** The app stores the order as
  `X-APPLE-SORT-ORDER`. The Nextcloud Tasks web app shows that order only when the list's sort mode
  is **Manual**; its default sort is something else, which is why a reorder can look "not
  persisted" there. The server does hold the new order.
- Tasks created in the web app have no `X-APPLE-SORT-ORDER`; like the web app, Forgor then uses the
  seconds from 2001-01-01 to `CREATED`, so tasks created in Forgor (steps of 1024) sort before them.
- Subtasks use `RELATED-TO;RELTYPE=PARENT`, like the web app. Writes change only the properties
  that changed; unknown properties, alarms, time zones and an existing `PRIORITY` survive untouched
  (Forgor has no flag and no priority).
- Apple Reminders may sync the same lists and rewrites whole resources. When a task changed on the
  server since it was loaded (HTTP 412), Forgor shows the server's version and a notice; there is no
  merge.
- Completing a recurring task is refused with a notice for now (the web app completes one
  occurrence and moves the due date).

## Docs

- `src/model/CONTRACT.md`: exact semantics of the task model.
- `docs/spikes/`: `PLANNER_HANDOFF.md` (the user's UI preferences in §4, platform knowledge in §5),
  `SPIKE_2_REPORT.md`, `DECISIONS.md`.
