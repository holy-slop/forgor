# Local-first part 5: Account, locations and Sync Issues — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make sync reachable from the app. That means sign-in and sign-out, Use Demo Server, sync passes driven by the app, a Location row that moves a list or board between the device and the connected backend, and one Sync Issues sheet. It also closes the engine items carried into part 5.

**Architecture:**
- The data layer already syncs: the `Workspace` has `connect(adapter)`, the engine and adapters exist, and lists and boards work against `MemoryDeckServer` and the memory CalDAV store.
- The app never calls `connect`. Nothing drives passes, and the conflict sheet is not rendered.
- This part has four strands:
  - **Engine items carried from part 4.** These go first.
  - **App-facing operations on the `Workspace`:** `foreground()`, status, location changes, sign-out Remove/Keep with `formerRemote`, re-linking, and storage issues.
  - **A persisted demo server.**
  - **The UI:** a Nextcloud… sheet, the Location row, the Sync Issues sheet, refresh wiring, and watching an open card's comments.

**Tech Stack:** TypeScript, Jest, Expo SDK 58 (Expo Go), `@expo/ui` SwiftUI, `expo-secure-store` (already used by `src/platform/accountStorage.ts`), `expo-web-browser` (already used by `browserLogin`).

**Spec:** `docs/superpowers/specs/2026-12-25-local-first-design.md`. Part 5 covers phase 5 ("Location changes, sign-in and sign-out flows, the Sync Issues sheet") plus every "Part 5" line in the spec's "Carried into later parts" sections. The spec's sections "Changing a location", "Account, sign-in and sign-out", "UI changes" and "Calls made without the owner" are binding. The decided conflict rules are in `docs/conflicts.md`. The highest row number used is #53, so new rows start at #54.

**Recoverable old code:** commit `76fbf99` removed the online-first account layer. You can read it with `git show 76fbf99^:<path>`, for example `src/features/auth/signOut.ts`, `src/features/auth/ExpiredSession.tsx`, `src/features/home/DemoMenu.tsx` and `src/data/demo/runtime.ts`. Treat these as reference for copy and behaviour only. They were built on controllers that no longer exist.

## Global Constraints

- Expo SDK 58 in Expo Go, iOS 26+, no custom native code, no new dependencies. Navigation stays `NavigationStack` in `src/Root.tsx`, and sheets stay sheets.
- `src/model` and `src/data` have no UI or platform imports. TDD applies for `src/model` and `src/data`. Every task ends with `npx jest`, `npx tsc --noEmit` and `npx expo lint` passing.
- Before UI work, read `docs/ui-preferences.md` and `docs/expo-ui.md`. Keep existing testIDs. UI is tested through testIDs in `src/features/**/__tests__`; there are no device tests.
- **Never sign the app in to the real server, and never call the real login flow in tests.** Tests inject `browserLogin` and the adapter factory. Tests use `createDemoAdapter` over the memory servers. Never run `npm run nc:*` in this part.
- No secrets, server URLs, login names, task or card text, or raw server messages in logs. Log lines carry `errorCategory` only. The account name shown in the UI is the login name, never the app password. Never update `README.md`.
- Sign-in is Login Flow v2 only (`browserLogin`). Credentials stay in SecureStore under `nextcloud.account.v1` (`src/platform/accountStorage.ts`).
- **No silent loss** (spec anti-goal). Sign-out, location changes and disconnecting the demo never drop a local change without an explicit choice.
- **No online-first leftovers.** No banner or row state for network trouble, no loading state for local data, and no edit refused because of sync.
- **Option ids and labels, exactly** (the first listed is the default):
  - Sign-out: **Remove from This iPhone** / **Keep on This iPhone**, plus Cancel. Disconnecting the demo uses the same choices.
  - Moving to the device: an alert "Move to This iPhone?" with the message `"<name>" will be deleted from <backend label>, and your other devices will lose it.`, a **Move to This iPhone** button and Cancel.
  - #55 (moving to the device while the cloud changed it since the last pull), `containerDeleteChanged`: `delete` "Delete Anyway", `keep` "Keep It on <backend label>".
  - A refused change (`readOnly`, reason `refused`): `retry` "Try Again", `discard` "Discard My Change". For lists, `device` "Keep on This iPhone" comes first.
  - Storage issues (Sync Issues): unreadable saved items show **Discard**.
- **Conflict numbering:** #54 is re-linking after signing back in (each row is a normal three-way merge against its remembered base). #55 is moving to the device while the cloud changed the container since the last pull.
- Commits follow the repo style and end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Use explicit pathspecs. Never push.

## Review Focus

1. **Signing out with Keep and then signing back in to the same account** must not duplicate anything. Kept lists and boards re-link, and edits made in between merge three ways. (Task 4: `sign out Keep, edit, sign back in: re-linked, edits merged, no duplicates`.)
2. **Moving a Nextcloud list to the device while offline, with cloud edits nobody here has seen:**
   - Nothing happens until online.
   - The cloud edits are pulled and merged.
   - Only then is the list deleted on the server.
   - If the cloud changed after that pull, the user is asked (#55).

   (Task 5: `moving to the device pulls unseen cloud edits before deleting`; `a cloud change after the pull asks #55`.)
3. **A refused edit keeps what the user typed.** Try Again sends it, and Discard My Change rolls it back. (Task 1: `a refused edit keeps the typed value; Try Again sends it`.)
4. **A demo connection survives an app restart** with its edits, and disconnecting it with unsent work asks first. (Task 3: `the demo server is restored after a restart`; `disconnecting the demo asks Remove or Keep`.)
5. **The app never awaits the network to show Home**, and an expired sign-in never blocks editing. (Task 2: `launch shows Home before the stored account connects`; Task 4: `an expired sign-in pauses sync and Sign In Again resumes it`.)

---

## File map

| File | Responsibility | Task |
| --- | --- | --- |
| `src/data/engine/cards.ts`, `boards.ts`, `lists.ts`, `holds.ts`, `columns.ts` | Carried engine fixes | 1 |
| `src/data/workspace.ts`, `src/data/sync/scheduler.ts`, `src/data/local/index.ts` | Lifecycle: meta at start, timers, disconnecting promise, foreground, status, cached sessions | 2 |
| `src/Root.tsx`, `src/platform/connectivity.ts`, `src/platform/appState.ts` | Drive passes from network and foreground; refresh wiring | 2 |
| `src/data/memoryStore.ts`, `src/data/demo/collections.ts`, `src/data/deck/memoryServer.ts`, `src/data/demo/server.ts` (new) | Demo servers: build, snapshot, restore, faults | 3 |
| `src/features/home/DemoMenu.tsx` (new) | Demo submenu | 3 |
| `src/data/account/` (new: `connection.ts`, `formerRemote.ts`) or `src/data/workspace.ts` | Connect a stored account at launch, sign-out Remove/Keep, re-link | 4 |
| `src/features/account/AccountSheet.tsx` (new) | The Nextcloud… sheet: Sign In, account name, Sign Out, Use Demo Server, Sign In Again | 4 |
| `src/data/engine/relocate.ts` (new), `src/data/store/lists.ts`, `boards.ts` | Location changes and cross-location task moves | 5 |
| `src/ui/details/LocationRow.tsx` (new), `src/features/home/Editor.tsx`, `src/features/tasks/ListPanel.tsx`, `src/features/deck/BoardSettings.tsx` | Location row | 5 |
| `src/features/conflicts/*` → Sync Issues, `src/data/store/localStore.ts` | Sync Issues sheet, auto-open, storage issues | 6 |
| `src/features/deck/CardDetailsSheet.tsx`, `src/features/smart/*`, `src/features/home/HomeScreen.tsx` | Watching an open card's comments, read-only notices in smart views, held marks, supports-based hiding | 7 |
| `docs/*`, spec | Docs and phone checks | 8 |

Tasks run in order.

---

### Task 1: Carried engine fixes

Fix every engine item carried to part 5. Start with the regression from part 4.

**Files:**
- Modify: `src/data/engine/cards.ts`, `src/data/engine/boards.ts`, `src/data/engine/lists.ts`, `src/data/engine/tasks.ts`, `src/data/engine/holds.ts`, `src/data/engine/boardHolds.ts`, `src/data/engine/moves.ts`
- Test: `src/data/engine/__tests__/cardMoves.test.ts`, `cards.test.ts`, `lists.test.ts`, `tasks.test.ts`, `boards.test.ts`, `holds.test.ts` (or the existing file that tests `reviewHolds`)

**Interfaces:** no new public interface. Each change affects behaviour only.

**The items:**
1. **Keep Column (#44) loses a card that was moved into the column and then deleted along with it.**
   - In `cards.ts` `sendDelete` and `boards.ts` `cardWorkPending`, skip the card while *either* its local column or its base column is deleted here. Keep the `purgeColumn` rule.
   - The column's delete then goes first, and the card's own DELETE follows on the next pass.
   - Update the two `cardMoves.test.ts` expectations: the column DELETE comes before the card DELETE, and the refused-delete test gets one more pass.
2. **Two lost card creates with the same title can swap their adoption.** In `cards.ts`, adoption tries the stamped column with the stamped title first, then the current values.
3. **A refused change keeps the user's value.**
   - Today `failed` resets the refused fields to base, so Try Again sends nothing. That happens in `lists.ts`, `boards.ts`, `tasks.ts` and the content rows that use `contentRows.ts` `failed`.
   - Change it so a refusal leaves local data as typed and marks `refused`.
   - **Try Again** clears `refused` and `attempts`, and the next pass sends the typed value.
   - **Discard My Change** rolls the refused fields back to base. For a refused create, it removes the row, as Discard does today.
   - A row marked `refused` is not sent again on its own.
   - Rename the `discard` label for reason `refused` to "Discard My Change" (Global Constraints). The labels for `createRefused` and `becameReadOnly` stay "Discard".
4. **A failed content check before a removal now counts.** It counts an attempt, and the fifth attempt refuses, per decision 10. This applies in `lists.ts` and `boards.ts`, which today stall with no limit.
5. **A held `fields` conflict made moot by a newer cloud copy is released.** When, on every clashing field, mine equals cloud, `reviewHolds` (tasks) and the board-content review (cards, columns, tags) release the hold and drop the conflict. The merged row then syncs normally. (Ruling: the conflict has gone away rather than being resolved by an edit, so decision 12 does not apply.)
6. **`movesOut` no longer blocks a list delete forever.**
   - Today a list delete waits indefinitely while a task moving out of it is held, refused, or bound for another backend, with no conflict shown.
   - Change it so a list delete waits only for moves out that can still be sent. A held or refused move out joins the list's `readOnly`/held reporting, so the user can see why.
   - A move bound for the device or another backend never blocks. Task 5 handles those moves as create plus delete.

- [ ] **Step 1: Write the failing tests:**
  - `Keep Column keeps a card moved into the column and deleted with it (#44)`;
  - `two lost creates with the same title keep their own cards after a move`;
  - `a refused edit keeps the typed value; Try Again sends it` (list rename and task title);
  - `Discard My Change rolls a refused edit back`;
  - `a refused board rename keeps the typed title; Try Again sends it`;
  - `a failing content check before a list delete refuses after five attempts`;
  - `a fields hold made moot by the cloud is released` (a task, and a card);
  - `a list delete does not wait for a held move out`.
- [ ] **Step 2: Run them and see them fail.** `npx jest src/data/engine`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run all checks.**
- [ ] **Step 5: Commit.** Subject: "Keep refused edits, release moot holds and fix the carried board cases".

### Task 2: Workspace lifecycle and passes driven by the app

**Files:**
- Modify: `src/data/workspace.ts`, `src/data/sync/scheduler.ts`, `src/data/local/index.ts`, `src/Root.tsx`, `src/features/home/useHome.ts` (`HomeServices.sync`), `src/features/sources.ts`, `src/features/tasks/TaskListScreen.tsx` / `useListMeta.ts`, `src/features/deck/DeckBoardScreen.tsx`
- Test: `src/data/__tests__/workspace.test.ts`, `src/data/sync/__tests__/scheduler.test.ts`, `src/data/local/__tests__/*`, `src/__tests__/Root.test.tsx` (or the existing Root test)

**Interfaces (produces):**
- **`Workspace.start()`** also loads `LocalMeta`: groups, smart lists, prefs and icons are cached in memory. `LocalMeta` gains a synchronous read API for what the screens gate on, so the settings gates and Home's groups no longer flicker. Existing async methods keep working.
- **`WorkspaceOptions.timers`** reaches the `SyncScheduler`. The scheduler takes the `Timers` interface, or the workspace adapts it to `setTimer`/`clearTimer`.
- **`Workspace.disconnect()`** keeps a disconnecting promise, and `connect()` awaits it before attaching a new engine. `connect` becomes `connect(adapter): Promise<void>`; update its callers and tests.
- **`Workspace.foreground(): void`** calls the scheduler's `foreground`.
- **`Workspace.status`** is `{ backend?: { id; label }; offline: boolean; auth: boolean }`, with `subscribe` so the UI can bind to it. It is read from the scheduler snapshot. This is not shown as a banner; Task 4 uses `auth` to offer Sign In Again.
- **When sync removes a list or board,** its cached `ListSession`/`BoardSession` is disposed and removed from the map. Today only LocalMeta forgets it.
- **`Root`:**
  - Passes `connectivity: networkConnectivity()` into the workspace and calls `workspace.foreground()` from `onForeground`.
  - Provides `HomeServices.sync = { run: () => workspace.sync({ full: true }) }`.
  - Pull to refresh in Home, in a list and on a board calls it. On device-only data it resolves at once.
  - Fixes the board-delete `.catch` in `Root.tsx`, which swallows errors: a failure reaches the board's alert.
- **Launch never awaits a backend.** Task 4 connects the stored account after Home renders.

- [ ] **Step 1: Write the failing tests:**
  - `start loads LocalMeta so groups are there on the first read`;
  - `the scheduler uses the workspace timers`;
  - `connect during an unfinished disconnect waits for it; one engine runs`;
  - `foreground runs a full pass after five minutes`;
  - `status reports offline and auth from the scheduler`;
  - `a list removed by sync drops its cached session`;
  - `pull to refresh runs a sync pass` (Home, through testIDs);
  - `launch shows Home before the stored account connects`;
  - `a failed board delete reaches the alert`.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run all checks.**
- [ ] **Step 5: Commit.** Subject: "Drive sync from the app and load device metadata at launch".

### Task 3: The persisted demo server and the Demo menu

**Files:**
- Create: `src/data/demo/server.ts`, `src/features/home/DemoMenu.tsx`
- Modify: `src/data/memoryStore.ts`, `src/data/demo/collections.ts`, `src/data/deck/memoryServer.ts`, `src/data/demo/index.ts`, `src/data/backends/demo.ts`
- Test: `src/data/demo/__tests__/server.test.ts`, `src/features/home/__tests__/demoMenu.test.tsx`

**Interfaces (produces):**
- **`createDemoServer(options: { now: () => Date; records: SyncStore }): Promise<DemoServer>`.** It restores from the `demo/…` records if they exist, otherwise it seeds the sample lists (`DEMO_LISTS`), tasks and boards (`createDemoDeckStore`).
  - `DemoServer` has `adapter: BackendAdapter` (with both parts), `faults: DemoFaults`, `save(): Promise<void>` and `clear(): Promise<void>`.
  - `save` runs debounced after every served request that changed state, so a restart keeps the server's state. `clear` deletes the `demo/…` records.
- **`snapshot()` / `restore(state)`** are added to `MemoryTodoStore`, `MemoryListCollections` and `MemoryDeckServer`. The state is plain JSON and covers every map and counter, including the deck clock and `nextId`. Ids and ETags survive, so stored remote refs keep pointing at the same items.
- **`DemoFaults`:**
  - `online: boolean` (all three servers' `network`);
  - `simulateCloudEdits(): Promise<number>`, which applies scripted edits that reach every conflict kind against the current contents (field clash, text clash → copy, edit vs delete, delete vs edit, a move clash, a list or board gone, read-only), modelled on the old `runtime.ts` and `faults.ts` `overlappingEdit`;
  - `failNextMove(): void`;
  - `hideList(id): void`.
- **`DemoMenu({ faults, onChange })`** is the **Demo** submenu of Home's ••• menu, shown only while the demo is connected. Its items:
  - Go Offline / Go Online: `demo-offline`;
  - Simulate Cloud Edits: `demo-cloud-edits`;
  - Fail Next Move: `demo-fail-move`;
  - Hide a List: `demo-hide-list`.

  Each item runs a sync pass after the change.

- [ ] **Step 1: Write the failing tests:**
  - `the demo server is restored after a restart` (edit through the workspace, save, rebuild from the same records, same contents and ids);
  - `snapshot and restore round-trip each memory server`;
  - `Simulate Cloud Edits produces each conflict kind after a pass`;
  - `Go Offline stops passes quietly; Go Online syncs`;
  - `the Demo submenu shows only while the demo is connected`.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run all checks.**
- [ ] **Step 5: Commit.** Subject: "Persist the demo server and bring back the Demo menu".

### Task 4: Sign in, sign out, Use Demo Server, re-link

**Files:**
- Create: `src/data/account/connection.ts`, `src/data/account/formerRemote.ts`, `src/features/account/AccountSheet.tsx`
- Modify: `src/data/workspace.ts`, `src/data/backends/nextcloud/index.ts`, `src/data/engine/lists.ts`, `src/data/engine/boards.ts`, `src/data/store/types.ts`, `src/Root.tsx`, `src/features/home/HomeScreen.tsx`, `src/features/auth/LoginScreen.tsx` (reuse `browserLogin`; the screen itself is removed if nothing uses it)
- Test: `src/data/account/__tests__/*.test.ts`, `src/data/__tests__/workspace.test.ts`, `src/features/account/__tests__/accountSheet.test.tsx`

**Interfaces (produces):**
- **`AccountConnection`** (pure, in `src/data/account/connection.ts`). Injected: `{ workspace, storage: { load; store; forget }, login: (server) => Promise<NextcloudAccount>, revoke: (account) => Promise<void>, makeAdapter: (account) => Promise<BackendAdapter>, demo: () => Promise<DemoServer> }`. It exposes:
  - `state`: `{ kind: 'none' } | { kind: 'nextcloud'; loginName; server } | { kind: 'demo' }`, plus `subscribe`;
  - `restore(): Promise<void>`: at launch, after Home renders, connects a stored account, or the demo if the demo was connected (a `demo/connected` record);
  - `signIn(server): Promise<void>`;
  - `useDemo(): Promise<void>`;
  - `signOut(choice: 'remove' | 'keep'): Promise<void>`;
  - `renew(): Promise<void>`: Sign In Again for the same account;
  - `pending(): { lists: number; boards: number; unsent: number }`: what sign-out would affect, so the sheet can warn.
- **`makeAdapter`** probes Deck. A 404 on the boards listing at connect time means the adapter has no `boards` part (spec: "Nextcloud without the Deck app has no `boards` part"). New boards then stay on the device (final review Minor 7).
- **Sign-out (and disconnecting the demo):**
  - **Remove** deletes every row of the backend's lists and boards: their contents, conflicts and LocalMeta. Before that, a warning names the count of unsent changes when there are any, through a second alert: "Remove Anyway" / Cancel.
  - **Keep** turns them into device items. Each row's `sync` moves to `formerRemote: { backend, account: '<server>|<loginName>' or 'demo', remote, base }`, and tombstones are purged. Unsent changes stay as local data. Use or extend the engine's `keepOnDevice`, but leave `formerRemote` behind.
  - Then the app password is revoked (`revokeAppPassword`), the stored account is forgotten, and the workspace disconnects.
  - For the demo, the `demo/…` records are cleared.
- **Re-link (#54).** On connecting the same account (equal `server|loginName`), a listed container whose remote ref matches a kept row's `formerRemote` attaches to that row: `formerRemote` becomes `sync` again with its base. Its contents then reconcile three ways against their remembered bases, using the normal engine rules. Kept rows with no match stay device rows. A different account never re-links, and `formerRemote` stays.
- **Expired sign-in.** A 401 puts the scheduler's `auth` flag on. Sync pauses quietly. The Home ••• menu gets **Sign In Again…** (`home-sign-in-again`), which runs `renew`. A different account in the login result is refused with the message "Sign in as <loginName> to keep syncing, or sign out first." Editing is never blocked.
- **`AccountSheet`,** opened from Home's ••• **Nextcloud…** (`home-account`). Its rows:
  - signed out: a server field (`account-server`), **Sign In** (`account-sign-in`) and **Use Demo Server** (`account-demo`);
  - signed in: the login name (`account-name`) and **Sign Out** (`account-sign-out`), which opens the Remove/Keep alert (`sign-out-remove`, `sign-out-keep`, `sign-out-cancel`);
  - with the demo connected: "Demo Server" and **Disconnect** (`account-sign-out`), with the same alert.
- **The Home ••• menu** shows the **Demo** submenu (Task 3) while the demo is connected.

- [ ] **Step 1: Write the failing tests** (all over memory servers, `login` and `makeAdapter` injected):
  - `sign in connects and pulls the account's lists and boards; device items stay on the device`;
  - `a stored account connects at launch after Home renders`;
  - `sign out Remove deletes the account's rows; with unsent changes it warns first`;
  - `sign out Keep turns the account's rows into device items with formerRemote`;
  - `sign out Keep, edit, sign back in: re-linked, edits merged, no duplicates`;
  - `a kept list deleted on the server meanwhile stays on the device`;
  - `signing in to a different account never re-links`;
  - `Nextcloud without Deck connects without a boards part; new boards stay on the device`;
  - `an expired sign-in pauses sync and Sign In Again resumes it`;
  - `Sign In Again as another account is refused`;
  - `Use Demo Server connects the demo; Disconnect asks Remove or Keep` (sheet, through testIDs);
  - `disconnecting the demo asks Remove or Keep`.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run all checks.**
- [ ] **Step 5: Commit.** Subject: "Sign in and out from Home, keep or remove the account's items, and re-link on return".

### Task 5: Changing a location

**Files:**
- Create: `src/data/engine/relocate.ts`, `src/ui/details/LocationRow.tsx`
- Modify: `src/data/store/types.ts` (`relocating`), `src/data/store/lists.ts`, `src/data/store/boards.ts`, `src/data/workspace.ts`, `src/data/engine/engine.ts`, `lists.ts`, `boards.ts`, `moves.ts`, `comments.ts`, `src/features/home/Editor.tsx`, `src/features/tasks/ListPanel.tsx`, `src/features/deck/BoardSettings.tsx`
- Test: `src/data/engine/__tests__/relocate.test.ts`, `src/data/__tests__/workspace.test.ts`, `src/features/home/__tests__/*`, `src/features/deck/__tests__/*`

**Interfaces (produces):**
- **`Workspace.locations(kind: 'list' | 'board'): { id: string | null; label: string }[]`.** `null` is On This Device. The list also contains the connected backend when it has that part.
- **`Workspace.setLocation(kind, id, backend: string | null): void`.** It records the wanted location at once, and the UI shows the new value immediately.
  - **Device → backend:** set `sync: { backend }` on the container, with no remote. The engine then creates it and pushes every row as a create (this already works for rows without sync). The board's local comments are reposted in order, one POST each, under the comment rules.
  - **Backend → device:** set `relocating: { from: backend, to: null }` on the container. The engine's relocate step:
    1. pulls and merges the container once;
    2. if the cloud changed the container since the previous pull, records #55 `containerDeleteChanged` with `delete` "Delete Anyway" and `keep` "Keep It on <label>". Until that is resolved, the container stays synced. Keep clears `relocating`.
    3. otherwise deletes the container on the server, then drops the sync metadata the way `keepOnDevice` does. `origin` is kept, and other people's comments become read-only (`mine` false stays).

    Offline, it waits like any other change.
  - The container stays fully usable throughout.
- **Cross-location task moves.** Moving a task from a synced list to a device list, or to a list on another backend, is a create on the target plus a delete on the source, done without asking. In `moves.ts`, `moveTarget` undefined becomes "leave the source". Use `leaveSource` and clear the row's `sync`. `movesOut` never waits on it (Task 1).
- **`LocationRow({ value, options, onChange, testID })`** follows `PickerRow`. It shows in List Settings (`HomeEditor` and `ListPanel`) and in Board Settings only while a backend that supports the kind is connected. testIDs: `location-row`, `location-option-device`, `location-option-<backend id>`.
  - Choosing On This Device for a synced container first opens the alert in Global Constraints (`location-confirm`, `location-cancel`).
  - A change applies at once, not on Done.
- **Archive** stays gated on `sync.backend` (`archivable`), which is already the case. Moving a board to the device hides Archive.

- [ ] **Step 1: Write the failing tests:**
  - `moving a device list to the backend creates it with its tasks`;
  - `moving a device board to the backend creates its columns, tags, cards and comments`;
  - `moving to the device pulls unseen cloud edits before deleting`;
  - `a cloud change after the pull asks #55; Keep It keeps the list synced`;
  - `moving to the device offline waits and goes when online`;
  - `a task moved from a synced list to a device list is deleted at the source`;
  - `the Location row shows only while a backend is connected` (UI);
  - `choosing On This Device asks first` (UI).
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run all checks.**
- [ ] **Step 5: Commit.** Subject: "Move lists and boards between the device and the account".

### Task 6: The Sync Issues sheet

**Files:**
- Modify: `src/features/conflicts/ConflictSheet.tsx` (rename it to `SyncIssuesSheet.tsx` and keep a re-export only if tests need one), `ConflictRow.tsx`, `useConflictPrompt.ts`, `useHeldItems.ts`, `src/data/store/localStore.ts`, `src/data/workspace.ts`, `src/Root.tsx`, `src/features/home/HomeScreen.tsx`
- Test: `src/features/conflicts/__tests__/*`, `src/data/store/__tests__/localStore.test.ts`, the Root and Home tests

**Interfaces (produces):**
- **Rendering.** `Root` renders the sheet over every screen, bound to `workspace.conflicts`. `useConflictPrompt` gives the auto-open gate: it opens when a new issue arrives and nothing is being edited (`editingActivity`). Home's ••• shows **Resolve Issues (N)** (`home-resolve-conflicts`, label renamed) while any exist.
- **Sections:** the existing conflict rows, then refused changes, containers gone in the cloud and read-only containers (the existing `readOnly`/`containerGone` kinds with their options). Keep on This iPhone is first wherever it is offered. The title is "Sync Issues".
- **Storage issues:**
  - `LocalStore` exposes `storageIssues(): { kind: 'saving' | 'unreadable'; count: number; message: string }[]` and `discardUnreadable(): Promise<void>`. The latter deletes the corrupt, other-version and orphaned records kept at hydrate.
  - The sheet shows them as their own section, with **Discard** for unreadable items. A save failure, retried by write-behind, shows as an issue until saving recovers.
  - The workspace routes them into the sheet's count.
- **`useHeldItems`** uses string ids for boards and cards (it currently uses numbers and `transfer` owners) and marks held rows in lists, boards and smart views with the existing `exclamationmark.triangle`.
- **Copy in the sheet** comes from `ConflictRow`'s existing helpers. Add a `READ_ONLY_TEXT` entry for every reason (`refused`, `createRefused`, `becameReadOnly`, `unreadable`).

- [ ] **Step 1: Write the failing tests:**
  - `the Sync Issues sheet opens on a new conflict while nothing is being edited`;
  - `it waits while a row is being edited`;
  - `Resolve Issues (N) opens it`;
  - `a refused change offers Try Again and Discard My Change`;
  - `an unreadable saved item shows with Discard, and Discard removes it`;
  - `a save failure shows until saving recovers`;
  - `held rows show the warning mark in a list and on a board`.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run all checks.**
- [ ] **Step 5: Commit.** Subject: "Show sync issues in one sheet".

### Task 7: Open cards, smart views and supported features

**Files:**
- Modify: `src/features/deck/CardDetailsSheet.tsx`, `src/features/deck/CardComments.tsx`, `src/features/smart/Results.tsx`, `src/features/smart/useSmartNotices.ts`, `src/data/store/listSession.ts`, `src/features/tasks/*` (icon row), `src/features/deck/*` (comments section)
- Test: `src/features/deck/__tests__/cardSheet.test.tsx`, `src/features/smart/__tests__/*`, `src/features/tasks/__tests__/*`

**Interfaces:**
- **Watching an open card.** `CardDetailsSheet`'s `Presentation` calls `workspace.watchComments(id)` while it is open, and releases the watch on close. Card-sheet tests get a `WorkspaceContext` provider (`features/__tests__/helpers/withWorkspace.ts`).
- **Smart views:**
  - An edit refused there because the list is read-only shows the list's read-only notice (`READ_ONLY_NOTICE`), as the list screen does. Today `Results.tsx:43` returns silently.
  - `discardRefusedEdit` is implemented in `ListSession` as the smart view's way to drop a refused in-place edit, so the row shows the stored value.
- **Supported features.** A board whose backend lacks `supports.comments` hides the comments section. A list whose backend lacks `supports.listIcons` keeps the device's icon fallback, so nothing is hidden there. Data stays on the row (spec "Backend adapters").

- [ ] **Step 1: Write the failing tests:**
  - `an open card watches its comments and stops on close`;
  - `a read-only edit in a smart view shows the notice and keeps the stored value`;
  - `a board without comment support hides the comments section`.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run all checks.**
- [ ] **Step 5: Commit.** Subject: "Watch open cards and show read-only notices in smart views".

### Task 8: Docs and phone checks

**Files:**
- Modify: `docs/features.md` (signing in, Use Demo Server, Location, Sync Issues), `docs/behaviour-rules.md` (refused edits, sign-out, location changes), `docs/conflicts.md` (#54, #55, the refused-change options, the moot-hold release, decision 12's note), `docs/architecture.md` (account connection, demo server, relocate step), `docs/development.md` (phone checks: the conflict editor's Menu look, sign in, Use Demo Server and the Demo menu, Location in both directions, sign out Keep and Remove, Sync Issues; remove the stale "Demo menu", "Status line" and "Conflicts on Go Online" items), `docs/ui-preferences.md` (Home ••• gains Nextcloud… and Resolve Issues), and the spec (strike the Part 5 lines this plan did, with "Done in part 5").

- [ ] **Step 1: Update the docs** against the code as built. Every claim must point to behaviour a test covers.
- [ ] **Step 2: Run all checks** and `bash scripts/leak-check.sh` (report pass or fail only).
- [ ] **Step 3: Commit.** Subject: "Describe accounts, locations and Sync Issues in the docs".
