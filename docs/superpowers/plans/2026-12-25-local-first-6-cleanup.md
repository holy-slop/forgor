# Local-first part 6: Cleanup, live scripts and docs — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish the local-first rebuild:
- remove what is left of the online-first app;
- pay down the engine duplication;
- close the small residuals carried from parts 3b–5;
- extend the live scripts to cover location changes;
- make the docs describe the app as built;
- then delete the superpowers spec and plans.

**Architecture:** Nothing new is built. Each task either:
- removes code with no live caller;
- refactors without changing behaviour, so the existing tests stay as they are;
- fixes a named residual test-first;
- or changes docs and scripts.

The engine refactor comes before the engine residuals, so the fixes land in the new shared module once.

**Tech Stack:** TypeScript, Jest, Expo SDK 58 (Expo Go), `@expo/ui` SwiftUI, and the Node live scripts in `scripts/` (`npm run nc:*`).

**Spec:** `docs/superpowers/specs/2026-12-25-local-first-design.md`. Part 6 covers:
- phase 6: live scripts, removal of the old controllers, and the docs;
- every "Part 6" line in the spec's "Carried into later parts" sections;
- the part 5 review residuals listed in Task 3 and Task 4.

The decided conflict rules are in `docs/conflicts.md`, with rows up to #55.

## Global Constraints

- Expo SDK 58 in Expo Go, iOS 26+, no custom native code, and no new dependencies. Navigation stays `NavigationStack` in `src/Root.tsx`.
- `src/model` and `src/data` take no UI or platform imports. TDD applies to `src/model` and `src/data`. Every task ends with `npx jest`, `npx tsc --noEmit` and `npx expo lint` passing.
- Keep the existing testIDs. Before any UI change, read `docs/ui-preferences.md` and `docs/expo-ui.md`.
- **Persisted keys never change.** Renaming variables must not change any stored key string: `LocalMeta` keys, `SyncStore` table names, the demo records, `nextcloud.account.v1`.
- **No silent loss** (spec anti-goal) and **no online-first leftovers.** Removing a feature is allowed only when nothing reachable writes its data.
- **Logs and secrets.** Log lines carry `errorCategory` only. No secrets, server URLs or hosts, login names, tunnel URLs, or task or card text may appear in commits, logs, reports or docs. Never update `README.md`.
- **The app is never signed in to the real server.** Only Task 6 runs `npm run nc:*`, which the owner has authorized. Server writes go only through `scripts/lib/testScope.ts` (CalDAV) and `scripts/lib/deckScope.ts` (Deck), and only to "Spike Test" or to throwaway "Spike Test…" lists and boards that the script deletes again. Run `bash scripts/leak-check.sh` after Task 6 and Task 7, and report only pass or fail.
- Commits follow the repo style and end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Use explicit pathspecs. Never push.

## Review Focus

1. **A refactor that changes behaviour.** Task 2 must leave every existing test assertion untouched; only import paths may change. A test that needs a changed assertion means the refactor changed behaviour. (Task 2: the full suite passes with `git diff --stat -- '*__tests__*'` showing import-only changes.)
2. **A rename that changes a stored key.** After Task 5, a device that saved groups, preferences or icons before the rename must still read them. (Task 5: `LocalMeta keys are unchanged by the rename`, a snapshot of the key strings that `LocalMeta` writes for a list and a board.)
3. **The live relocation check touching anything outside the test scope.** Moving a list to the device deletes it on the server. The script may do this only to a throwaway "Spike Test…" list or board it created in the same run, and the guard must refuse anything else. (Task 6: `the relocation check refuses a target outside the test scope`, a unit test of the guard.)
4. **Removing description-draft recovery while something can still write a `description:` draft.** (Task 1: `no code path writes a description draft`, a grep-style test or an assertion over `BoardSession`'s draft writers.)
5. **Docs that describe code that no longer exists.** (Task 7: each doc claim the reviewer samples matches code, and a grep for the removed names in `docs/`, `AGENTS.md` and `src/**/CONTRACT.md` finds nothing.)

---

### Task 1: Remove dead code and online-first leftovers

**Files:** each item below names its own files. Tests: the `__tests__` next to each module, plus `src/__tests__/Root.test.tsx`.

The items:
1. **Dead modules and exports.** Remove each one, together with its tests, after re-checking with grep that nothing outside tests uses it:
   - `src/data/deck/labels.ts` and its test (`planLabelEdit`);
   - `TaskHolds` and `TaskHoldsHost` (`src/data/taskConflicts.ts`, from about line 322 to the end);
   - `isTransient` (`src/data/errorText.ts`);
   - `openAccountRecords` (`src/platform/syncStore.ts`);
   - `createLocalMeta` and `createAccountStorage`, plus `accountNamespace` if it ends up unused (`src/platform/localMeta.ts`);
   - `ClosableSyncStore` (`src/data/sync/store.ts`);
   - `PERSIST_FAILED` (`src/data/sync/messages.ts`);
   - `isFiniteNumber` (`src/data/sync/guards.ts`);
   - `cardFields` (`src/data/deck/merge.ts`);
   - `endIndex` and `moveInList` (`src/data/deck/order.ts`);
   - `applyTaskMap` (`src/data/store/lists.ts`), only if nothing inside the module uses it;
   - `StatusLine` (`src/ui/components/States.tsx`).
2. **The Deck "upcoming" and "overview" client calls.** Remove `listUpcomingCards`, `listOverviewCards` and `listUpcomingCardsViaBoards` (`src/data/deck/client.ts`). Also remove their checks in `scripts/deck-integration.ts` and the script guard entries. Smart views are local now. With these gone, the spec's "upcoming: done cards left out" live check is moot.
3. **`LocalMeta` methods with no caller:** `renameList`, `moveBoardPrefs`, and `setIcon`/`getIcon` if, after checking, the icon picker doesn't use them. Also remove the leftover `sections`/`membership` cleanup in `forgetList`. Keep the `listIds` repair in `readGroups` only if a test shows it is still reachable.
4. **Home's tag-edit retry queue** (`HomeScreen.tsx`, `useHome.ts`). `workspace.editTag` is a synchronous local edit, so a failed edit can no longer be retried. Remove the queue and its UI.
5. **Description-draft recovery:**
   - `CardDetailsSheet.tsx` and `CardDescriptionField.tsx` (the recovery UI);
   - `boardSession.ts` (around lines 328–350);
   - the `description:` branch of the engine's `draftKeys`.

   Nothing writes a `description:` draft any more; only `comment:` drafts are written. Card title recovery stays (`CardEntry.tsx`, `boardSession.ts`).
6. **Small residuals:**
   - `ListSession`'s unused `now`. Drop the parameter and its callers in `workspace.ts` and the tests.
   - `fixtures.ts`'s `name in ids` becomes `Object.hasOwn(ids, name)`, or a `Map`.
   - `killAndRelaunch` in `Root.test.tsx` unmounts its first tree in a `finally`, so a failed assertion no longer leaks it.
   - The spec's "`Tx` type export" item: if `Tx` is re-exported from more than one place, keep one export; otherwise ledger it as already done.

- [ ] **Step 1: Write the failing tests:**
  - `no code path writes a description draft`;
  - `a tag edit has no retry state` (Home, through testIDs: no retry row after an edit);
  - `killAndRelaunch unmounts the first tree when an assertion fails`.
- [ ] **Step 2: Run them and see them fail** (the description and tag ones fail while the code still exists).
- [ ] **Step 3: Remove the items.** Re-run `npx tsc --noEmit` after each group, so a missed caller shows up straight away.
- [ ] **Step 4: Run all checks.**
- [ ] **Step 5: Commit.** Subject: "Remove the online-first leftovers and dead exports".

### Task 2: Share the container engine code and split `boards.ts`

**Files:**
- Create: `src/data/engine/containers.ts` (shared list and board helpers), `src/data/engine/boardConflicts.ts`, `src/data/timers.ts`.
- Modify: `src/data/engine/boards.ts`, `lists.ts`, `contentRows.ts`, `tasks.ts`, `relocate.ts`, `boardHolds.ts`, `cards.ts`, `engine.ts`, `src/data/sync/writeBehind.ts`, `src/data/sync/scheduler.ts`, `src/data/account/leave.ts`, `src/data/account/formerRemote.ts`.

**Interfaces:**
- **`containers.ts`** exports the helpers that `lists.ts` and `boards.ts` now duplicate. Each gets one implementation, parameterised by kind and accessors:
  - `reconcile`, `dropConflicts`, `failed` (also the variant in `contentRows.ts`), `reviewFields`, `heldFields`, `holdFields` (shared with `boardHolds.ts` and `cards.ts` where their shape is the same), `release`/`releaseMoot`;
  - the option consts `DEVICE`, `RETRY`, `DISCARD`, `DISCARD_MINE`, `KEEP`;
  - `FALLBACK_MESSAGE` (also redefined in `lists.ts:26` and `tasks.ts:18`).
- **`boardConflicts.ts`** takes the review, resolve and rollback half of `boards.ts`: `reviewConflicts`, `readOnlyConflict`, `reviewReadOnly`, `reviewKept`, `resolveBoard`, `chooseFields`, `keepBoard`, `keepOnDevice`, `rollBack*`, `discard*`. `boards.ts` keeps the listing, merge and push. Each file ends under about 600 lines.
- **`relocate.ts`:** `relocateList` and `relocateBoard` share one skeleton, with per-kind accessors. The engine steps get distinct names (`relocateLists`, `relocateBoards`).
- **`src/data/timers.ts`** holds `Timers` and `realTimers`. `writeBehind.ts` and `scheduler.ts` import them from there.
- **`leave.ts`** uses the engine's `keepOnDevice` per container instead of its own copy. Board contents are gathered by one helper, used by `leave.ts`, `formerRemote.ts` and the engine's `contentsOf`.

- [ ] **Step 1: Record the baseline.** Run `npx jest --silent 2>&1 | tail -5` and note the count.
- [ ] **Step 2: Move and merge the code.** No behaviour changes. Where two copies differ, keep the difference as a parameter and name it.
- [ ] **Step 3: Run all checks.** The test count matches the baseline, and `git diff --stat -- '*__tests__*'` shows only import-line changes. If an assertion would have to change, stop and report it as a behaviour difference.
- [ ] **Step 4: Commit.** Subject: "Share the list and board engine code and split boards.ts".

### Task 3: Engine residuals

**Files:** `src/data/engine/*`, `src/data/account/*` and their tests; `docs/conflicts.md`.

Each item gets a failing test first. The test names are given here.

**From part 3b:**
- `a moveClash resolution lifts orphans in its own transaction`, and the same for Try Again.
- `a held row meeting a complex clash makes a copy and is released`. The copy holds the user's text, so the hold is moot.
- `a crash between recording folded asks and the choice write leaves every ask held`. Record and hold in one transaction.
- `dropUnheld drops only unheld conflicts`, a test that pins `dropUnheld` alone.

**From part 5:**
- `a moot card hold compares mine to the conflict's cloud value, not the base`.
- `Keep List and Keep Board reset attempts`.
- `deleting a list whose rename was refused sends the delete`. Clear an update's `refused` when the user deletes; the delete gets its own refusal if the server refuses it.
- `Discard on a becameReadOnly task whose home list is gone purges it in one tap`. Limit the home-gone branch to the `refused` reason.
- `a board move to This iPhone ends on the refused conflict after MAX_ATTEMPTS failed comment listings`. Count failed listings in `relocating.attempts`.
- `a kept board with only a sent stamp is adopted on re-link`.
- `moving a kept item to the account re-links it when its former container is still listed`, instead of creating a second copy.
- `a relocation conflict resolves by its payload, not the row's current state`. `isRelocation` reads the conflict.
- `a 403 on a delete already sent for a moved-back item records no refusal`. `failed()` / `setRelocating` skip `back` rows.
- `renew revokes the new app password when storing it fails`, with a `disposed` check between building the adapter and disconnecting.
- `the sign-out warning doesn't count a reorder of a read-only list`. `pendingOf` leaves out `order` for read-only lists, as `listRelinks` already does.
- **Coverage only** (no behaviour change expected): the column and tag decision-12 guard; Try Again for a refused column title; the card labels moot path; a partial failure moving a device board to the account (no duplicates on retry); the board-side delete race and Keep on This iPhone for a refused board move; a sign-out during a pass; a failed `restore`; demo re-link of boards.

- [ ] **Step 1: Write all the failing tests.**
- [ ] **Step 2: Run them.** Expect the behaviour tests to fail; the coverage tests may pass.
- [ ] **Step 3: Fix each item, in `containers.ts` where it is shared.**
- [ ] **Step 4: Update `docs/conflicts.md`** where a row's behaviour changed.
- [ ] **Step 5: Run all checks.**
- [ ] **Step 6: Commit.** Subject: "Close the engine residuals from parts 3b to 5".

### Task 4: App, account and demo residuals

**Files:** `src/Root.tsx`, `src/features/**`, `src/data/account/connection.ts`, `src/data/demo/*`, `src/data/store/localStore.ts`, `src/data/local/index.ts`, and their tests.

Each item gets a test.

**Account:**
- `renew revokes the old app password after the new sign-in succeeds`.
- `AccountConnection survives an effect re-run`. Create it and dispose of it in the same effect, or make `restore` work after a re-run, so Fast Refresh doesn't leave it inert.

**Demo:**
- `a demo restore that fails shows a storage issue instead of reseeding silently`. When the records can't be read, record an unreadable storage issue in Sync Issues and seed. Discard clears it.
- `a served demo write is saved before the device stores its result`. Save on the request path before the response resolves, or flush when the response is applied. Either way, a crash cannot leave the device ahead of the server.
- `Simulate Cloud Edits finds pending rows through the store's own table layout`. Export the `LocalStore` row-key helper and use it in `cloudEdits.ts`.
- `DemoFaults.setOnline` replaces the module-level `setOnline` in `DemoMenu.tsx`. The label redraws on any change.
- `Hide a List is hidden when every list is hidden`.

**UI:**
- `a board-delete metadata failure is logged`, with the category only, in `Root.tsx`.
- `LocationRow shows the matching option's label, or the device, when the value isn't offered`.
- `held rows show the warning mark in smart results and tagged cards`.
- The storage source type is declared once (`StorageIssues`), together with the empty value. `StorageIssueRow` moves to its own file. The saving count leaves out corrupt tokens that were marked again.
- `useSmartRows` clears only the refused uid's typed title. A comment states that it relies on a list screen and a smart view never being mounted together. Test: `a refusedEdit left by the list screen is dropped when a smart view shows the list`.

**Data and tests:**
- `LocalMeta.load reads list and board keys in one prefix scan`, if `KeyValueStore` can scan; otherwise ledger it.
- The `CACHED` key regex in `src/data/local/index.ts` is anchored.
- These test assertions are fixed to really assert something: the status identity in `workspace.test.ts` (capture before `sync`, compare after); `SyncIssuesSheet.test.tsx`'s `toBeDefined`.
- The `AppState` mock in `polish.test.tsx` moves to shared setup.
- The `deviceStore` and `flaky` test helpers merge.

- [ ] **Step 1: Write the failing tests.**
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run all checks.**
- [ ] **Step 5: Commit.** Subject: "Close the app, account and demo residuals".

### Task 5: Name list ids as ids

**Files:** the files that name a list id `url`. Samples: `src/data/local/index.ts` (`listPrefs`, `getListPrefs`, `forgetList`, `removeList`); `src/features/home/useHome.ts`, `listDeletion.ts`, `home.ts`, `Editor.tsx` (`setUrls`); `src/features/smart/SmartScreen.tsx`, `useSmartRows.tsx`, `Results.tsx`, `SmartEditor.tsx`; `src/features/tasks/useListMeta.ts`, `ListPanel.tsx`, `TaskListScreen.tsx`; and the comments in `src/model/queryItems.ts`, `src/features/tasks/details/ListPicker.tsx` and `src/platform/localMeta.ts`.

- [ ] **Step 1: Write the test `LocalMeta keys are unchanged by the rename`.** It snapshots the exact key strings that `LocalMeta` writes for a list's prefs, a board's prefs, an icon and the groups. It passes before the rename.
- [ ] **Step 2: Rename.** Variables, parameters and comments that hold a list id become `listId` / `listIds`. Real URLs (CalDAV hrefs, server addresses) keep their names. Stored key strings do not change.
- [ ] **Step 3: Run all checks.** The snapshot test still passes.
- [ ] **Step 4: Commit.** Subject: "Name list ids as ids".

### Task 6: Live scripts

**Files:**
- Modify: `scripts/lists-integration.ts`, `scripts/boards-integration.ts`, `scripts/lib/testScope.ts`, `scripts/lib/deckScope.ts`, `docs/live-scripts.md`.
- Test: `scripts/lib/__tests__/*` (create it if it is missing; check `jest.config` roots).

**Interfaces:**
- **`nc:lists`:**
  - Its date check gets a second read in a non-UTC zone (live-scripts rule 8). For example, re-run the read under `TZ=America/New_York` in a child process, or construct the zone through `Intl`.
  - Its cleanup deletes every list with the run's name, not just the first.
- **New relocation step in `nc:lists`:**
  1. Create a device list "Spike Test Relocate <run>" with two tasks.
  2. `setLocation(..., 'nextcloud')` and run a pass. Check that the server has the list and both tasks.
  3. Edit a task on the server through the scoped client, `setLocation(..., null)` and run a pass. Check that the edit was merged on the device, the server list is gone, and the device list remains with `sync` cleared.
- **The same relocation step in `nc:boards`,** with a "Spike Test Relocate <run>" board holding a column, a card and a comment.
- **Scope guards.** `testScope.ts` and `deckScope.ts` allow deleting a collection or board only when its name starts with "Spike Test" and the script created it in this run. A unit test covers each guard: `the relocation check refuses a target outside the test scope`.

- [ ] **Step 1: Write the guard unit tests and see them fail.**
- [ ] **Step 2: Implement the guards and the script steps.**
- [ ] **Step 3: Run all checks.**
- [ ] **Step 4: Run the live scripts:** `npm run nc:lists`, `npm run nc:boards`, `npm run nc:deck-integration`. Report each step's PASS/FAIL only, with no server output, names or URLs. Confirm that cleanup left no "Spike Test Relocate" item behind.
- [ ] **Step 5: Run `bash scripts/leak-check.sh`.**
- [ ] **Step 6: Update `docs/live-scripts.md`.**
- [ ] **Step 7: Commit.** Subject: "Check location changes against the real server".

### Task 7: Docs for the app as built

**Files:**
- `docs/architecture.md`: rewrite "Local storage" for the `LocalStore` / `SyncStore` / `LocalMeta` layout and `platform/legacyData.ts`. Fold in the spec's domain model, sync metadata, backend adapters and engine sections as they were built. Remove the old file names.
- `docs/features.md`: fold in the spec's "Calls made without the owner" and the owner's decisions, as product rules. Fix the archive line.
- `docs/behaviour-rules.md`: line ~57 ("Waiting to send", "refuses the op", "only Retry").
- `docs/conflicts.md`: lines ~75–80 (description draft).
- `docs/nextcloud-api.md`: lines ~108, 202, 934, 936 and 942. These are the recovery policy as the engine does it (lost responses, `sent` stamps, refusals, MAX_ATTEMPTS).
- `docs/development.md`: the sample-data mention.
- `src/model/CONTRACT.md`: lines ~52 and 218.
- `AGENTS.md`: the Purity line names "codec, engine and adapters" instead of "controllers and transport". The Layout line matches `src/data` as built. The testing line drops "device-only and needs no sign-in": the app can use the demo server; it never signs in to the real server.
- **Code comments** that still say "controller", "account store" or "held op". Samples: `caldav/client.ts:12`, `caldav/objects.ts:21`, `caldav/types.ts:32`, `deck/client.ts:41,395`, `deck/order.ts:2`, `structure.ts:5`, `taskConflicts.ts`, `ui/components/useNoticeQueue.ts:1`, `sync/conflicts.ts:307`. Also the double blank line in `account/formerRemote.ts`.

- [ ] **Step 1: Update the docs** against the code as built. Each claim must match code that a test covers.
- [ ] **Step 2: Grep for stale names.** `docs/`, `AGENTS.md` and `src/**/CONTRACT.md` must not contain `controller` (except history notes), `ConflictSheet`, `state.storage`, `taskListStorage`, `keptTitles`, `transferRecords`, `tagEdits` or `forgor-sync.db` (except where `legacyData.ts` deletes it).
- [ ] **Step 3: Run all checks and `bash scripts/leak-check.sh`.**
- [ ] **Step 4: Commit.** Subject: "Describe the local-first app in the docs".

After the final review, the controller deletes `docs/superpowers/` (both specs and all plans, including this one) in one commit. The owner's rule is that finished superpowers docs are deleted once their useful parts are folded into `docs/`.
