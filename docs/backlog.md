# Backlog

Refactors, and faults we know of. Add an entry with its scope and starting files (paths from `src/`; Kotlin files are in `modules/forgor-compose`), and keep existing behaviour tests through each extraction. A limit that waits on an upstream release goes to [SwiftUI and `@expo/ui`](expo-ui.md), [Compose and `@expo/ui`](compose-ui.md) or [Known gaps](development.md#known-gaps) instead.

## Faults on both systems

- A title that a sync renames while its row is open goes back to the old one on leaving the row, even if nothing was typed. (`model/reducer.ts` `blurEdit`, `features/tasks/useEditableTitle.ts`)
- A time in an hour that the clock change skips just before midnight, as in Greenland, moves the date. (`features/tasks/details/dueLogic.ts` `setTime`)
- A details sheet closes without its unsaved changes when the list or board is deleted elsewhere. (`features/tasks/details/useTaskDetails.ts`, `useDevice.ts`)
- Done on a card whose new column was deleted meanwhile leaves the card where it was, without a message. (`data/store/boardSession.ts` `moveCardToColumnEnd`)
- Saving an edited comment overwrites what a sync changed in it meanwhile. (`features/deck/useDiscussion.ts`)
- After an answer in Sync Issues that failed, the message is lost if the conflict changed meanwhile. (`features/conflicts/useSyncIssues.ts`)
- "Deleted here, changed in the cloud" for a list doesn't record what changed, as a board's does, so an answer already chosen stays when something else is added. (`data/engine/lists.ts`, compare `data/engine/boardHolds.ts`)
- "Tap Add to resume your title" can show on a board that has become read-only and so has no +. (`data/store/boardSession.ts` `recoverTitle`)
- A listing of all lists or all boards that always times out shows no message, also on pull to refresh: that part just doesn't sync, while the other does. (`data/engine/engine.ts`, `data/sync/scheduler.ts`)
- The same for a single list or board: if its answer takes the server more than 60 s to begin, which a very long list on a slow server could need, it is given up at every pass and stops syncing without a message. (`data/requestLimit.ts`)
- Delete Board doesn't say that the people a board is shared with lose it, as moving it does. (`features/deck/useBoardSettings.ts`)
- Deleting a list, or moving it to the device, doesn't say that the people it is shared with lose it; the listing doesn't ask for its shares. (`data/workspace.ts`, `data/caldav/collections.ts`)
- Delete Column doesn't say that the column's archived cards are deleted as well. (`features/deck/useBoardSettings.ts`)
- A tag without a colour, as an old Deck can have, can be created again but not renamed: the empty colour goes out as it was read, and Deck refuses it. (`data/deck/client.ts` `updateLabel`)
- Done on a card while one of its comments is being edited drops that edit without asking. (`features/deck/useCardDetails.ts`, `useDiscussion.ts`)
- In Add Tags for selected reminders, Cancel (on Android Back, too) doesn't ask about a tag whose letters JavaScript hasn't heard yet. The details sheets ask the field first on Android. (`features/tasks/ListPanel.tsx`, `ListPanel.android.tsx`)
- "This board is read-only." can appear late, when the board is opened the next time, if the screen was left before it was shown. (`data/store/boardSession.ts` `notice`, `features/deck/useDeckNotices.tsx`)
- What was typed in a title before its list turned read-only is refused without a message when the screen or the app is left. (`features/tasks/useTypedTitles.ts`)
- A letter typed right after accepting a date chip, before the field has the shorter title, brings the date phrase back. (`features/tasks/useEditableTitle.ts` `acceptSuggestion`)
- A reminder made with Return in a tag or custom list that it doesn't match disappears from there once its row is left. It is still in its list. (`features/smart/useSmartRows.tsx`)
- After a sync deleted the reminder being edited, or while a folded one hides it, the list's session still names it as the edited one. Android's screens check for it; on iOS no effect is known. (`data/store/listSession.ts` `editingUid`)
- Sync Issues can open by itself over a confirmation question asked from a row or from Home, as those don't count as editing. (`ui/editingActivity.ts`)
- An image in a card's description is loaded from wherever it is, so opening a shared card tells that host the reader's address and the time. Load only images from the account's server, or on a tap. (`features/deck/editor/extensions.ts`)

## Android

**Open difference from iOS: dragging to another level or column.** On iOS a drag makes a task a subtask, takes it out of one, and brings a card to another column. On Android it stays among siblings or in the column; Indent, Outdent and Move to do the rest. The shared part is ready: `moveTask` (`model/`, [contract](../src/model/CONTRACT.md)) and `dropTask` take a new parent, and `useCardDrop` with `BoardSession.moveCard` a new column. What is missing is Kotlin: `ReorderableList` reports only the rows a drag went between, not a level or a column, and it can't turn the pages of Columns.

Accepted for now. Those about typing need JavaScript to be busy at that moment.

- **Titles, while JavaScript is busy.** A title passed through with Backspace and Return is written back whole and can undo a rename from sync. After a sync deletes the row that Backspace went into, the field can show less than is stored. In flat lists and All a few rare sequences end in another row or drop the text. `CAN_LOSE` in `features/tasks/__tests__/titleTyping.android.test.tsx` names those the default runs meet; other seeds find more ([Compose](compose-ui.md#what-jest-shows-and-what-it-doesnt)). A paste of several lines meets these more often than the same lines typed, about 1.3 to 3.5 times in three sequences with Backspace right behind the paste, also those that store fewer reminders. (`TitleLines.kt`)
- Lines pasted at the very moment their list becomes read-only or is deleted are shown joined without a space ("onetwo"). Nothing is stored, and the text can be copied. With a space, letters typed fast across a refused Return would be parted. (`features/tasks/titleLines.ts`)
- Swiping a sheet closed can skip the question about unsaved changes if the last letters haven't reached JavaScript. (`SheetView.kt`, `ui/details/sheetFields.ts`)
- If two card titles were typed ahead into a column that a sync deletes, only the last is offered again. (`data/store/boardSession.ts` `recovered`)
- After leaving a long description, the field below shifts for a few frames. (`SteadyPlace.kt`)
- A dragged column has square top corners in Board Settings. (`features/deck/BoardSettings.android.tsx`)
- TalkBack doesn't say how deep a subtask is. (`features/tasks/TaskRow.android.tsx`)
- After Return TalkBack also says "<title> deleted", because the one field is emptied for the next row. (`TitleFieldView.kt`)
- Android 7 (API 24): after leaving the description editor with Back the keyboard stays open, with the cursor in the card's title. (`features/deck/CardDescriptionField.android.tsx`)
- **Sign-in:** a redirect to another address on the same host isn't recognised and ends in an error; a Wi-Fi login page is taken for the server's new address; a poll answer of JSON `null` is polled on until the 20 minutes are over. (`features/auth/browserLogin.android.ts`)
- `ClockField` has no JVM test for how the dial goes on after a skipped hour, which also ignores a held hand. (`ClockFieldView.kt`)
- Sheets lose their draft when the display size or language changes. Keeping it needs drafts that outlive the activity.

## iOS

- Two lines pasted over a selected text that is the same as the second ("Milk", "Eggs" over "Eggs") are taken for a word with its Return and become "MilkEggs". The field doesn't report the selection from before the edit. (`ui/lineEdit.ts` `brokenText`)
- Several lines pasted into Add Tag or Add Subtask become one entry if UIKit's one-line field turns their line breaks into spaces, which it probably does; not checked on a phone. JavaScript adds one entry per line as soon as the breaks reach it. Otherwise the Swift field has to report the pasted text itself (`shouldChangeCharactersIn`). (`modules/native-drag/ios/EntryField.swift`, `ui/details/useEntryField.ts`)
- In a smart list, a new row jumps to the end of its section when the row above leaves. Android keeps it in place. (`above` in `features/smart/sections.ts`, `features/smart/useSmartRows.tsx`)

## Refactors and follow-ups

- No checks run on a push, so a change made for one system can break the other unnoticed: a GitHub workflow with `npx jest --ci`, `npm run typecheck` and `npx expo lint`. (`.github/workflows/`)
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
- (iOS) In right-to-left layouts the entry field draws the submitted text at the left edge instead of the right (`modules/native-drag/ios/EntryField.swift` `SubmittedTextField`).
- Remove `ConflictCenter.moveOwner` (only tests call it) together with the old-to-new id map its `resolve` reads (`data/sync/conflicts.ts`).
