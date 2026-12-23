# Forgor v1 developer handoff

Start with [AGENTS.md](AGENTS.md) for repository rules, [v1 decisions](docs/spikes/DECISIONS.md#v1-2026-12) for rationale and [Nextcloud API](docs/nextcloud-api.md) for wire formats.

## Run and verify

From a checkout of `main` with dependencies installed locally, run `npx expo start --go --tunnel --port 8199`. Scan the QR code in Expo Go on iOS 26+ and choose **Try with sample data**.

**DOM components.** Keep shared worktree symlinks for tests. Expo DOM components such as the TipTap editor do not load in development when `node_modules` is a symlink outside the project root. Serve the revision under test from a checkout with its own dependencies.

Run `npx jest`, `npx tsc --noEmit` and `npx expo lint`. Add failing tests first for changes to model or data. Run `scripts/leak-check.sh` before every push. Use demo data only for agent UI tests, CI and screenshots. The account section in [MORNING_TEST.md](MORNING_TEST.md) is for the owner alone.

## Architecture and data flow

1. `App.tsx` → `src/Root.tsx` restores the session or offers login and demo. Root owns the SwiftUI NavigationStack. Under `src/features/`, `home/HomeScreen.tsx` leads to `tasks/TaskListScreen.tsx`, `smart/SmartScreen.tsx` and `deck/DeckBoardScreen.tsx`. Boards and due results open cards in `deck/CardDetailsSheet.tsx`, a sheet over the current screen built from the same frame as the task details sheet (`ui/details/`); its edits are a draft until Done. `deck/CardDescriptionField.tsx` shows the description read-only through the TipTap bridge in `deck/editor/` and edits it as raw Markdown. Lists, groups, boards and tags are edited in Settings sheets built on `ui/details/SettingsSheet.tsx` (`home/Editor.tsx`, `deck/BoardSettings.tsx`, `home/TagSettings.tsx`), opened from the gears in Home's Edit mode and from the list and board ••• menus. Tag renames and deletions apply across lists and boards (`home/tagEdit.ts`).
2. `src/data/accountRuntime.ts` creates the authenticated clients, write session, account store and registry of board controllers. Demo uses `src/data/demo/` and memory stores. `src/platform/accountStorage.ts` handles Keychain access and `localMeta.ts` supplies account-scoped SQLite for preferences, groups, sections, smart filters and transfer records. Keep UI and platform imports out of `src/data/` and `src/model/`.
3. `src/data/accountStore.ts` discovers lists, checks ctags and shares a controller per list across screens. `taskListController.ts` exposes optimistic snapshots and serializes pending changes through `caldav/`. The model patches VTODOs while preserving unfamiliar properties. Refresh keeps the original edit base. On 412 only a verified match to an uncertain write permits continuing with a new ETag. Otherwise a conflicting server version wins with a notice.
4. Subtree MOVE locks both lists, checks collisions and moves parents first. Reconcile both sides after interruption. Destination UIDs count as moved before local membership cleanup. Use the saved record to retry remaining work. Multiple failures can leave the outcome unclear.
5. `src/data/deck/boardController.ts` runs one FIFO queue per board. GET before full PUT protects unrelated fields, though another writer can still race. A persistent edit 404 drops that operation with a notice after refresh and at most one retry. Failed comment sends retain text for manual review. Only the latest due request publishes to Today and Scheduled.
6. HTTP or OCS 401 pauses writes. `src/features/auth/ExpiredSession.tsx` prompts over the mounted UI. Renew the same account to resume controllers with current data. The transport never resends captured bodies. Missing or read-only lists retain pending counts and offer Discard. Unavailable cards expose unsent comment text for Copy. Confirmed discard stops sends before cleanup. See [recovery details](docs/nextcloud-api.md#client-recovery-policy).

### SwiftUI List rows

Give every Button in a multi-button List row `buttonStyle('borderless')` or `buttonStyle('plain')`. With automatic styling, one tap can fire every button in the row, including Discard. Keep destructive actions limited to their labels even when shown alone. `src/__tests__/buttonRows.test.ts` is only a narrow same-file syntax guard. It can miss composed, mapped or aliased buttons. Audit the rendered row and [test each tap on iPhone](MORNING_TEST.md#6-your-account-owner-only).

### Recovery rules

- A vanished list leaves Home counts and smart results. Retire its active editor even if the list returns before blur. Keep each typed title separately for Copy or Discard on the list and Home. Never enqueue those texts. Expiry counts them separately from changes to sync. Switching accounts with pending work requires discard confirmation.
- Show failures as banners and queue one-time notices separately. A permanent refusal lets other tasks proceed. Retry the write explicitly or revert only the unchanged rejected revision (Discard for a new reminder). Offline, authentication, timeout, rate limit and server failures can resume. Handle 412 as a conflict.
- Completed → Clear verifies surviving children before deleting parents. Confirmed missing cards refresh the due feed. A transient read failure leaves the row visible.
- Keep one comment send in flight per card. Clear only the submitted draft revision. Authentication rejection can resume after renewal. Uncertain delivery requires manual review before resending.

## Live scripts

Run privately with an authorized account. The app has no write guard. Never sign it in as an agent. Never place account details in the repo, logs, screenshots, Expo, EAS or CI.

1. Keep script configuration and credentials only in `~/.config/nc-tasks-spike/`. Set the `server` field of `config.json` locally. Run `npm run nc:login` privately and grant Login Flow v2 in the browser. Never collect a main password.
2. Reserve **Spike Test** and that prefix for disposable objects. Run `npm run nc:setup -- --create` for the standing task list. The owner supplies a separate board named exactly **Spike Test**. Stop on ambiguous targets or guard failures.
3. `scripts/lib/testScope.ts` guards CalDAV. Run `npm run nc:integration` for task round trips and conflicts and `npm run nc:lists-integration` for temporary lists and subtree moves. Temporary lists are permanently deleted.
4. `scripts/lib/deckScope.ts` guards `npm run nc:deck-integration`. It reuses the standing board and cleans up created columns, cards, labels and comments. Temporary names use the reserved prefix. Soft deletes may persist. Check cleanup after interruptions. Leave everything outside the test scope untouched.
5. Optional `npm run nc:fixtures` reads the standing list and deletes and repopulates `src/model/__tests__/fixtures/nextcloud/`. Use only with verified synthetic content and a clean fixture directory. The built-in checks cannot detect all private data. Review raw files privately before staging.

## CI

E1 is complete. After linking, EAS runs `checks.yml` on pushes and pull requests targeting main.

**EAS cloud simulators are no longer used** (since December 2026, when the plan's simulator minutes ran out). Do not start Expo Simulators sessions or run `e2e/demo-smoke.sh` and `e2e/run-flows.sh`, which need one. The owner tests on the phone through Expo Go with **Try with sample data** ([MORNING_TEST.md](MORNING_TEST.md)). `.eas/workflows/e2e-ios.yml` runs both scripts in one paid session on pushes to main once the repository is linked to EAS: remove or disable its trigger before linking.

The scripts are kept up to date by static checks: every testID they use must exist in `src/` (grep for it), and `bash -n` must pass. The smoke test covers the demo list, the keyboard flow, list search and Show Completed. The four flows cover reminder entry, details (due date, repeat and a tag), completion and repeat, renaming a tag from its Home gear, list creation, List Settings, renaming from the Home gear and deletion, Today and search, and the Deck board (List and Columns views, the leading circle and (->), in-place title edits, the card sheet's tags, description, Archive and Delete, and Board Settings). The runner takes a flow name substring, for example `e2e/run-flows.sh today-search`, continues after failures and exits nonzero if any flow failed.

**One-time owner setup.** In the Expo dashboard, open the project → GitHub, install the Expo GitHub app, connect the repository and set the base directory if needed. Verify a `checks.yml` run appears on the next push to main.

## Refactor backlog

- Add a demo fault hook to fail a batch move or hide a list during inline editing. Exercise Move Results, Retry Move, List Unavailable and Home recovery on native iOS without an account.
- Revisit automatic scrolling when SwiftUI List supports positioning a draft. Keep off-screen drafts until mount or cancellation. Avoid rebuilding the list on keyboard transitions to preserve focus.
- Replace deprecated React Native Clipboard for recovery text. Recheck embedded time-zone transitions and the first repeated hour after ical.js upgrades.

W8b estimates are medium (M) and large (L). Paths start at `src/`. Keep existing behavior tests through each extraction.

| Group | Size | Scope and starting files |
| --- | --- | --- |
| G1 | I1 L, I2 M, M1 M | Split large screens and share row bindings, notice selection and confirmations. `features/tasks/{TaskListScreen,ListPanel,TaskListToolbar,TaskRow}.tsx`, `features/tasks/useRowActions.ts`, `features/smart/{SmartScreen,SmartEditor,Results,useSmartRows}.tsx`, `features/home/{HomeScreen,Editor}.tsx`, `features/home/{useHome,operations}.ts`, `ui/components/NoticeAlert.tsx` and `features/tasks/__tests__/screenLocks.test.tsx` plus `features/smart/__tests__/{screens,rows}.test.tsx` if needed |
| G2 | I3 L | Extract board transforms, label commands and comment recovery behind one queue. `data/deck/boardController.ts` |
| G3 | I4 L | Separate transfer records and move orchestration from write reconciliation. Preserve list locks. `data/accountStore.ts`, `data/taskListController.ts` |
| G6 | M2 M, M3 M | Share field retirement timers and extract board preferences, page selection and column layout. `features/tasks/useKeyboardHandoff.ts`, `features/deck/{CardEntry,DeckBoardScreen}.tsx` |
| G7-M4 | M | Share local date formatting while keeping wording with screens. `features/tasks/TaskRowDetails.tsx`, `features/tasks/details/dueLogic.ts`, `features/deck/board.ts`, `features/smart/logic.ts` and `features/deck/__tests__/board.test.ts` if needed |
| G8-M6 | M | Extract the styles and layout observers from the read-only description renderer `features/deck/editor/DescriptionEditorDom.tsx`. `features/deck/CardDescriptionField.tsx` and `features/deck/editor/` wrapper, DOM view, controller, types, barrel and tests. |
| G9 | M8 M | Separate date and search helpers from query composition and isolate persistence. `model/{queries,index}.ts`, `data/local/index.ts`, `model/__tests__/queries.test.ts` and `features/smart/__tests__/logic.test.ts` |
| G10 | M9 M, M10 M | Share CalDAV fixtures and explicit request gates. Move demo fault injection into test helpers. `data/memoryStore.ts`, `data/deck/{memoryServer,memoryStore}.ts`, and the account, list, Deck and demo test harnesses that use their instrumentation, including `data/deck/__tests__/client.test.ts`, `features/deck/__tests__/CardDescription.test.tsx`, `features/tasks/__tests__/transfers.test.ts`, `features/tasks/details/__tests__/session.test.ts` and the script guard tests. |

## Limits and deferred features

- Restarting loses in-memory drafts, kept titles and queued edits. Even after renewal, missing or read-only lists can retain pending work.
- SQLite move records survive sign-out. Corruption blocks sending. After both a lost MOVE response and a failed refresh, inspect both lists. A missing read after a PUT without an ETag may retain only a later title edit.
- Deck has no conditional card PUT. Concurrent edits can race, and late delivery can duplicate a manual comment resend. Local 23:59 is ambiguous after travel.
- QA2 #11 was dropped to protect keyboard continuity. Scroll to expose the last info button while typing. The Expo Go DomWebView toast can cover controls. See [phone checks](MORNING_TEST.md#7-known-gaps-and-parked-checks) for native accessibility and simulator limits.
- Native drag across parents or columns needs a development build and an Apple developer account. Notifications, location, attachments, assignee management, archived browsing, TestFlight distribution and a custom app icon remain deferred.
