# Backlog

Refactors, and faults we know of. Add an entry with its scope and starting files (paths from `src/`; Kotlin files are in `modules/forgor-compose`), and keep existing behaviour tests through each extraction. A limit that waits on an upstream release goes to [SwiftUI and `@expo/ui`](expo-ui.md), [Compose and `@expo/ui`](compose-ui.md) or [Known gaps](development.md#known-gaps) instead.

## Faults on both systems

### Data loss: the owner decides

- **Moving a board to the device** deletes it on the server with its archived cards and their comments, which Forgor never reads, and drops start dates, assigned people and attachments. The question before it doesn't say so. (`data/engine/relocate.ts`, `ui/details/useLocation.ts`)
- **Moving a list to the device, or Delete List,** deletes the whole calendar, with any events in it. Forgor reads only the tasks and doesn't notice the events. (`data/engine/lists.ts` `sendDelete`, `data/caldav/objects.ts`)

### Others

- **A dropped connection isn't always "offline".** `toAppError` doesn't know the `FetchError` of `expo/fetch`. Five in a row can put a change in Sync Issues, and a full pass that failed can count as done for five minutes. Found by reading, not tried. (`data/errors.ts`)
- If storing a new account fails at Sign In, its app password isn't revoked; Sign In Again does revoke it. (`data/account/connection.ts` `signIn`)
- A title that a sync renames while its row is open goes back to the old one on leaving the row, even if nothing was typed. (`model/reducer.ts` `blurEdit`, `features/tasks/useEditableTitle.ts`)
- A list that is deleted elsewhere while it is open leaves its empty screen. (`features/tasks/useTaskListScreen.ts`)
- In Today and Scheduled, items with the same due date keep the store's order, so an edited one can jump behind the others. (`model/queries.ts` `datedItems`)
- A time in an hour that the clock change skips just before midnight, as in Greenland, moves the date. (`features/tasks/details/dueLogic.ts` `setTime`)
- Done on a card whose new column was deleted meanwhile leaves the card where it was, without a message. (`data/store/boardSession.ts` `moveCardToColumnEnd`)
- Saving an edited comment overwrites what a sync changed in it meanwhile. (`features/deck/useDiscussion.ts`)
- After an answer in Sync Issues that failed, the message is lost if the conflict changed meanwhile. (`features/conflicts/useSyncIssues.ts`)
- "Deleted here, changed in the cloud" for a list doesn't record what changed, as a board's does, so an answer already chosen stays when something else is added. (`data/engine/lists.ts`, compare `data/engine/boardHolds.ts`)
- "Tap Add to resume your title" can show on a board that has become read-only and so has no +. (`data/store/boardSession.ts` `recoverTitle`)

## Android

Accepted for now. Those about typing need JavaScript to be busy at that moment.

- **Titles, while JavaScript is busy.** A title passed through with Backspace and Return is written back whole and can undo a rename from sync. After a sync deletes the row that Backspace went into, the field can show less than is stored. In flat lists and All a few rare sequences end in another row or drop the text. `CAN_LOSE` in `features/tasks/__tests__/titleTyping.android.test.tsx` names them. (`TitleLines.kt`)
- Swiping a sheet closed can skip the question about unsaved changes if the last letters haven't reached JavaScript. (`SheetView.kt`, `ui/details/lastLetters.ts`)
- If two card titles were typed ahead into a column that a sync deletes, only the last is offered again. (`data/store/boardSession.ts` `recovered`)
- After leaving a long description, the field below shifts for a few frames. (`SteadyPlace.kt`)
- A dragged column has square top corners in Board Settings. (`features/deck/BoardSettings.android.tsx`)
- TalkBack doesn't say how deep a subtask is. (`features/tasks/TaskRow.android.tsx`)
- **Sign-in:** a redirect to another address on the same host isn't recognised and ends in an error; a Wi-Fi login page is taken for the server's new address; a poll answer of JSON `null` is polled on until the 20 minutes are over. (`features/auth/browserLogin.android.ts`)
- `ClockField` has no JVM test for how the dial goes on after a skipped hour, which also ignores a held hand. (`ClockFieldView.kt`)
- Sheets lose their draft when the display size or language changes. Keeping it needs drafts that outlive the activity.

## iOS

- In Sync Issues, Done doesn't look again whether a sync changed an issue since it was drawn; Android does. (`rechecks` in `features/conflicts/useSyncIssues.ts`)
- In a smart list, a new row jumps to the end of its section when the row above leaves. Android keeps it in place. (`above` in `features/smart/sections.ts`, `features/smart/useSmartRows.tsx`)

## Refactors and follow-ups

- Both Roots turn a route's text into a screen on their own. (`Root.tsx`, `Root.android.tsx` `destination`)
- `PRODID` says "Forgor for iOS" on Android too. (`model/vtodo.ts`)
- A stored account whose restore fails at launch (`makeAdapter` throws) stays signed in but unconnected, with no Sign In Again, until the next launch: retry or offer Sign In Again (`data/account/connection.ts` `restore`).
- Discard on a list that became read-only purges a reminder moved in from a list being deleted without moving its subtasks up first, as the refused branch does (`data/engine/lists.ts` `discardWork`, `moveChildrenUp`).
- `LocalMeta.load` reads each list's and board's preferences and icon with its own `get` (two per list, one per board). One prefix scan would need a scan on `KeyValueStore`; expo-sqlite's kv-store has no prefix query (`getAllKeysAsync` reads every key, and `multiGet` is one `getItemAsync` per key), so it waits for a key-value store that can scan, or for `LocalMeta` to move onto the device's `SyncStore` (`data/local/index.ts` `load`, `data/local/store.ts`, `platform/localMeta.ts`).
- A demo save that fails is logged but not shown in Sync Issues, and nothing retries it until the next change saves again (`data/demo/server.ts` `write`).
- Each served demo request that changed the demo server saves its whole state (every list, task and board, one batch) before it answers, one save after another, so a pass with many writes does one save per write. Saving only what changed, or one save for the writes a pass sends together, would cut that (`data/demo/server.ts` `saved`, `data/backends/demo.ts` `served`).
- `reviewFields` casts the held view's `mine` and `base` to `Record<string, unknown>` to read fields by name; a typed field accessor would drop the casts (typing only, no behaviour change; `data/engine/containers.ts` `reviewFields`).
- `EngineContext.hold`'s `false` branch and its drop of the `previous` hold use a plain `center.drop`, so a hold set on that conflict meanwhile could lose it, the same race `dropIf` closes elsewhere; it needs a held-row check across every table (`data/engine/engine.ts` `hold`, `data/sync/conflicts.ts` `dropIf`).
- `EngineContext.record` picks update or record with `center.has` outside the center's `serial`, so a concurrent drop can make it record again; the worst case is one extra re-record (`data/engine/engine.ts` `record`, `data/sync/conflicts.ts`).
- `AccountConnection.closing` is per connection: a Fast Refresh remount that makes a new connection with the demo connected doesn't wait for the old one's save and disconnect (dev only; `data/account/connection.ts` `dispose`, `restore`).
- A re-run of Root's launch effect opens a second `Workspace` over the same store before the first one is disposed (dev only, from before the local-first rebuild; `Root.tsx`).
- Rename the `controller` variables in the smart and tasks hooks to `source`, the name the screens' sources go by now (`features/smart/useSmartRows.tsx`, `features/tasks/`).
- Remove `ConflictCenter.moveOwner` (only tests call it) together with the old-to-new id map its `resolve` reads (`data/sync/conflicts.ts`).
