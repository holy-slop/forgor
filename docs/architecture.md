# Architecture

## Code map

`App.tsx` enters `src/Root.tsx`, which owns the session and SwiftUI `NavigationStack`. Home opens task lists, smart results and boards. Smart results and boards open cards in a details sheet like the task details sheet (there is no card route); its edits are a draft until Done, and the description is edited in place as Markdown. Search stays on Home.

| Directory | Responsibility |
| --- | --- |
| `src/model` | Pure TypeScript task trees, ordering, recurrence, queries and VTODO codec ([contract](../src/model/CONTRACT.md)) |
| `src/data` | Account runtime, store, list and board controllers, CalDAV, Deck REST and OCS, local metadata interfaces and in-memory demo |
| `src/platform` | SecureStore and account-scoped SQLite adapters, native link opening |
| `src/features` | Sign-in, Home, lists, smart results, Deck and the TipTap Expo DOM component in `deck/editor` |
| `src/ui` | Shared SwiftUI components, theme and editing interactions |

The Node scripts reuse the model and data layers, so both stay free of platform and UI imports. See the [API reference](nextcloud-api.md) for wire formats.

## Architecture and data flow

1. `App.tsx` → `src/Root.tsx` restores the session or offers login and demo. Root owns the SwiftUI NavigationStack. Under `src/features/`, `home/HomeScreen.tsx` leads to `tasks/TaskListScreen.tsx`, `smart/SmartScreen.tsx` and `deck/DeckBoardScreen.tsx`. Boards and due results open cards in `deck/CardDetailsSheet.tsx`, a sheet over the current screen built from the same frame as the task details sheet (`ui/details/`); its edits are a draft until Done. `deck/CardDescriptionField.tsx` shows the description read-only through the TipTap bridge in `deck/editor/` and edits it as raw Markdown. Lists, groups, boards and tags are edited in Settings sheets built on `ui/details/SettingsSheet.tsx` (`home/Editor.tsx`, `deck/BoardSettings.tsx`, `home/TagSettings.tsx`), opened from the gears in Home's Edit mode and from the list and board ••• menus. Tag renames and deletions apply across lists and boards (`home/tagEdit.ts`).
2. `src/data/accountRuntime.ts` creates the authenticated clients, write session, account store and registry of board controllers. Demo uses `src/data/demo/` and memory stores: an in-memory CalDAV store with ETags and 412, seeded through the production codec, and the real Deck client over a simulated Deck server (`data/deck/memoryServer.ts`) that wipes omitted fields like Deck does, so tests expose incomplete PUTs. `src/platform/accountStorage.ts` handles Keychain access and `localMeta.ts` supplies account-scoped SQLite for preferences, groups, smart filters and transfer records.
3. `src/data/accountStore.ts` discovers lists (VTODO-capable calendars, including mixed ones, minus Deck's generated calendars), loads all of them for the Home counts and reloads a list only when its ctag changed (lists without a ctag every time). It shares a controller per list across screens. `taskListController.ts` exposes optimistic snapshots and serializes pending changes through `caldav/`. The model patches VTODOs while preserving unfamiliar properties. Refresh keeps the original edit base. On 412 only a verified match to an uncertain write permits continuing with a new ETag. Otherwise a conflicting server version wins with a notice.
4. `src/data/transfers.ts` (`TransferRunner`, hosted by the account store) moves tasks between lists. Subtree MOVE locks both lists, checks collisions and moves parents first with `Overwrite: F`. Reconcile both sides after interruption. Destination UIDs count as moved before local membership cleanup. Use the saved record (`transfer/<id>` in the `SyncStore`; without one the legacy `transfer.v1.*` key in the account's key/value store, which moves to the `SyncStore` when first read) to retry remaining work. Multiple failures can leave the outcome unclear. With a `SyncStore`, a move made offline is queued (`placement: 'queued'`, record state `queued`): its subtree is locked in the source (`TaskListController.lockMoving`, `src/data/movingLocks.ts`) and the account snapshot shows it dimmed at the end of the target. `runQueued` runs the queue in FIFO order after the lists' refresh and flush; a task the cloud moved elsewhere or deleted holds it on a `moveClash` or `editedDeleted` conflict (owner `transfer`), once every other list could be read. A queued move waits out failures that may pass (offline, sign-in, server trouble, or another list unreadable while its task is missing), with the reason as its notice; after 5 such runs (offline, sign-in and cancelled ones don't count) it is held on `readOnly` (Try Again / Cancel Move). A refusal ends it, unless part of its subtree is still in a source list that waits to be deleted: then it is held on `containerDeleteChanged` (Keep List / Delete Anyway), so the delete can't take the subtree along; Keep List releases that list's other moves held on the same question. The queue lives in `src/data/transferQueue.ts` and the stored records in `src/data/transferRecords.ts`. A list deleted while queued moves leave it keeps its DELETE back (`CollectionTasksHost.blocked`, also while a move is held on a conflict) and stays writable for them; `runQueued` sends the delete after they land. Every list delete waits until the stored queue could be read (`movesError` says why meanwhile). Edits that cascade over the moving subtree (completing or deleting its parent, renumbering siblings) apply to the rest and leave it as it was; a tag renamed everywhere reaches it too and is sent before the MOVE. In the target list its rows can be selected for Move to List (moving on retargets, moving back cancels); any edit of them shows "still moving".
5. `src/data/deck/boardController.ts` runs one FIFO queue per board. Its writes are plain, serializable `DeckOp` data (`ops.ts`): `transforms.ts` applies each optimistically and `executor.ts` sends it, comments and tags included. GET before full PUT protects unrelated fields, though another writer can still race. A persistent edit 404 drops that operation with a notice after refresh and at most one retry. Failed comment sends retain text for manual review. Only the latest due request publishes to Today and Scheduled.
6. HTTP or OCS 401 pauses writes. `src/features/auth/ExpiredSession.tsx` prompts over the mounted UI. Renew the same account to resume controllers with current data. The transport never resends captured bodies. Missing or read-only lists retain pending counts and offer Discard. Unavailable cards expose unsent comment text for Copy. Confirmed discard stops sends before cleanup. See the [recovery policy](nextcloud-api.md#client-recovery-policy) and the [recovery rules](behaviour-rules.md#recovery-rules).

## Libraries

| Need | Choice | Why |
| --- | --- | --- |
| CalDAV discovery and reads | tsdav | Runs on Hermes; handles discovery, `REPORT` and `MKCALENDAR`. ts-caldav was rejected: its update rebuilds the whole ICS from its own model and drops unknown properties. |
| CalDAV writes, Deck | plain `fetch` | `If-Match`, `If-None-Match: *` and 412 stay explicit, and the body is exactly the codec's ICS. |
| iCalendar | ical.js | A component tree that keeps unknown properties, parameters and subcomponents, so the codec changes only what changed. |
| Sign-in | Login Flow v2 + `expo-web-browser` | The user signs in on the server's own page; the app only ever holds an app password (named "Forgor (iOS)" on the server). |
| Secrets | `expo-secure-store` | Key `nextcloud.account.v1`, `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`: not backed up, not synced. Signing out revokes the app password on the server, then deletes the key. |
| Rich text | TipTap v3 in an Expo DOM component | Deck stores Markdown and Expo Go supports the web editor. TipTap and `marked` are pinned together. |

## Local storage

- SQLite key-value storage is account-prefixed and injected from the platform layer; demo uses disposable memory.
- Metadata and unfinished moves survive sign-out for same-account recovery. A corrupt move record blocks sending rather than guessing.
- The list icon is the dead property `{urn:forgor}list-icon` with a local fallback (some servers may refuse dead properties).
- Board view and the selected column are remembered per board, by stack ID, because a column's position changes on reorder.
