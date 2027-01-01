# Compose and `@expo/ui` on Android

Read before UI work on Android, together with [UI preferences](ui-preferences.md). Which component does what is in [Android views](architecture.md#android-views); this page says why, and what goes wrong otherwise.

Checked on `@expo/ui` 58.2.1 with Compose 1.12.1 and Material 3 1.5.0-beta01. Kotlin files are in `modules/forgor-compose/android/src/main/java/expo/modules/forgorcompose/`.

## After an update of `@expo/ui`

These depend on something private, or on Material's sizes. Tests can't tell that all of them still work.

- **Versions.** `modules/forgor-compose/android/build.gradle` repeats the Compose versions of `node_modules/@expo/ui/android/build.gradle`. Make them equal again.
- **`PresentedContent`** (`modules/forgor-compose/src/Sheet.tsx`) is taken out of the element that `@expo/ui`'s own `ModalBottomSheet` returns. Without it a WebView or other React Native view in a sheet gets no touches. Open a card with a description and tap it.
- **`getStateId`** (`TitleField.tsx`, `AddField.tsx`): `@expo/ui` doesn't export how it passes a native state to a view, so we read `__expo_shared_object_id__` ourselves. Type a title, and add a tag.
- **Material's clock** (`AROUND_DIAL` and `BELOW_DIAL` in `ClockFieldView.kt`): how much of it is not the dial. If that changes, the hand no longer follows the finger. Drag the hour and minute hands once.
- **`SpokenFocus.kt`** finds the focused title through `RootForTest`, which Compose means for tests. With TalkBack on, open a title in a list and on a board: TalkBack has to read the field, not New Reminder or Back. Then Return on the keyboard on the screen: TalkBack has to stay on the key.
- **`FirstFocus.kt` and the dark bar in `SheetView.kt`** rely on how a new window hands out the focus, and on the sheet's window being found. On API 24: a card's sheet opens without a keyboard, New List with one, the colour dialog without, a card opened from a title that is being edited fills the whole sheet (try ten times), and the white Back button is on a dark bar in all sheets. None of these three has an automated test.
- **Shorter ways** may exist by then: a sheet that can refuse to close, a list that reorders, `graphicsLayer` with an animated value.

## What `@expo/ui` lacks

A reorderable list, swipe actions, a navigation stack, a sheet that says when the user tried to close it, a text field that keeps up with fast typing between rows, and most TalkBack words. They are in `modules/forgor-compose` (`index.ts` lists them), or in `src/Root.android.tsx` for navigation.

## Titles

### One field moves with the edited row

- **Symptom:** letters typed right after Return go to the row above or are lost.
- **Cause:** a field per row takes the focus only once JavaScript has made the new row, and the keyboard drops letters while its connection moves from one field to another.
- **Rule:** a list has one `TitleField`. `ReorderableList`'s `editing` names its row, and when that changes the new row takes over the React elements and native views of the one before. So render the edited row like the others, and never put a `key` that depends on the row on the field or on anything around it. A row's component must not keep state about its reminder, because it can go on as another's. (`src/features/tasks/EditableTitle.android.tsx`, `TitleFieldView.kt`)

### The field runs ahead of JavaScript

- **Symptom:** a title overwrites a newer one, or letters end up in another row while the app is busy.
- **Cause:** the field handles Return and Backspace at once; JavaScript hears of them later.
- **Rule:** the field counts lines and numbers its events, and JavaScript replays them in order on the real rows. The rules are the comment on `TitleLines` (`TitleLines.kt`); `src/features/tasks/titleLines.ts` follows them. Change both, and the shared cases in `titleCases.txt` with them ([below](#what-jest-shows-and-what-it-doesnt)).
- **`rowsAround`** (`src/features/tasks/rowsAround.ts`) tells the field which titles are above and below. Without it Backspace into the row above restarts the keyboard's connection.

### Pasted lines

Several lines come in one change of the text. `brokenText` (`BrokenText.kt`) compares it with the text before and so tells them from a Return. If something was selected (`originalSelection`), that says exactly what was put in. `TitleLines` then goes from row to row with them as if they had been typed very fast, so there is no event of their own: JavaScript gets one `return` for each line but the last, in one task, and makes all rows before anything is drawn.

### Changing a field's text from outside

- **Symptom:** the next letters are lost, or autocorrect loses the word.
- **Cause:** a text set by JavaScript while a word is being composed restarts the keyboard's connection. `@expo/ui` has Compose's older `BasicTextField`, which also takes a new text over only when it is composed next.
- **Rule:** don't empty or correct a field from JavaScript while it is typed in. What adds with Return is `AddTextField`, over the module's `AddField`, which empties itself. (`AddLines.kt`, `src/ui/details/addLines.ts`)

### Return

- Compose moves or ends the focus itself for the keyboard actions Next and Done. `Go` is the only one it leaves to the app, so fields that go on after Return use it.
- Gboard sends a held Backspace as single ones, 50 ms apart from the first on, and their key events say nothing of a repeat. Only a real keyboard's do (`repeatCount`). `DeletePace.kt` tells them apart by the time.
- A letter is handled at once, but a key event waits its turn, so Return could overtake a Backspace. `KeyboardOrder.kt` puts them in order for every field.

### Focus events

Compose reports "not focused" when a field appears, before it ever had the focus. That is no blur. (`TitleFieldView.kt`)

## Taps can overtake letters

- **Symptom:** the last letters, or the last tag, are missing after Done.
- **Cause:** text and taps reach JavaScript by different ways.
- **Rule:** in a sheet, whatever saves, closes or opens something else first has every field report, through the sheet's `SheetFields` (`src/ui/details/sheetFields.ts`): `finish()` for Done and opening a subtask, which also adds what is left in an add field, and `hear()` for Cancel and Back. An edit that adds to a draft builds on the draft as of the last event, not on the rendered one.

## `ReorderableList` and `SwipeRow`

The props are documented in `modules/forgor-compose/src/ReorderableList.tsx` and `SwipeRow.tsx`. What is easy to get wrong:

- **Keys** must be unique, or rendering throws.
- **`onMove`**, for a list that is dragged by itself (Home, Board Settings), must change `data` before it returns. An answer that comes later is a refusal to the list, and the row goes back. `to` counts before the row is taken out.
- **`renderItem`** must be stable, and rows memoised. Only the rows near the screen are mounted, so scrolling renders new ones all the time. `useStableCalls` (`src/features/tasks/list/useStableCalls.android.ts`) gives rows callbacks that don't change.
- **Animations in a row.** `LazyColumn` knows the keys of only about 100 rows around the visible ones. A row dragged farther counts as new, and an animation of its appearance would start again on every scroll and hide it. (`ReorderableListView.kt`)
- **A list in a list** can't scroll. In a sheet the page itself is the list, and its other parts are rows (`src/features/deck/BoardSettings.android.tsx`).
- **Long press** starts the drag, so a row needs another way to whatever a long press would do. In an `RNHostView` inside a row, `onLongPress` fires and the drag starts as well.
- **`SwipeRow`** works only inside a `ReorderableList`. Give actions that mean different things different `id`s: a tap is looked up by `id` in the newest props. New actions appear only once the row lies still.
- **`scrollToKey`** has to be called for the edited row, and again once the keyboard is open. Compose only keeps the caret in view, not the row's notes and date. (`src/features/tasks/list/useRevealed.android.ts`)

## `DragArea`

Task lists and boards drag between levels, columns and pages. A `DragArea` (`modules/forgor-compose/src/DragArea.tsx`) is around their lists and does all of the dragging. Each `ReorderableList` in it only says where its rows are (`dropPlaceOf`) and scrolls.

- **Why not in the list.** In Columns every page is a list of its own, and the page that the finger came down on can leave the screen during the drag. Whatever follows the finger, draws the line and the lifted row, and lands it, must outlive the page.
- **The rules are iOS's.** `Outline.kt` and `DropTarget.kt` port `Outline.swift` and `DragLanding.swift` of `modules/native-drag`, with their tests. Change both. `Carry.kt` decides when the page turns, whether letting go is a drop, and when the row is put back; `DragAreaView.kt` only measures and draws.
- **A page that isn't shown can still say that it is on the screen.** A pager keeps the neighbours of the current page composed without placing them, and their `LayoutCoordinates` stay attached with the last position. Ask only lists that are placed (`whilePlaced` in `DragAreaView.kt`).
- **The lifted row is a picture** that its own list keeps drawing (`Modifier.carried`), so that row stays composed wherever the list and the pages go. This also keeps its page.
- **After a drop** the row flies to its place, which the list tells once JavaScript has answered. So `onMove` changes the data before it returns here, too.

## Back

- **Symptom:** Back leaves the screen while a swiped row is open, although Compose has a `BackHandler`.
- **Cause:** React Native's activity gives Back to JavaScript's `BackHandler` first, on Android 16 too, because `predictiveBackGestureEnabled` is off in `app.json`. Menus, dialogs and sheets are windows of their own and get it before that.
- **Rule:** use `useBack` (`src/ui/useBack.android.ts`). The last one enabled wins. Effects of children run before their parents', so a parent's handler that is to come after its children's goes in a component placed before them (`RouteBack` in `src/Root.android.tsx`).

## Sheets

- **Refusing to close.** `@expo/ui`'s sheet can only switch gestures off, and nobody hears of the attempt. `Sheet` asks the last `useSheetGuard` or `useSheetBack` that was added (`modules/forgor-compose/src/sheetHandlers.ts`).
- **`dismissDisabled`** (`src/ui/details/DetailsSheetFrame.android.tsx`) alone silences the swipe and Back alike. With `isDirty` passed as well, Back works as Cancel (`useSheetBack` in `SheetHeader`): that is how Back leaves a subtask. Any other page inside a sheet needs its own `useBack` to go back to the page before it, also when nothing was changed.
- **Height.** A sheet is as high as its content. Give it content that fills the height.
- **A closing sheet** shows its last content until it is gone. A question or notice that must go at once belongs beside the sheet, not in it.
- **A field that changes its place** among its siblings is a new one to Compose: focus and keyboard go. If something can appear above a field, such as an error, put it in a `Column` that is always there (`src/ui/details/SettingsSheet.android.tsx`).
- **Scrolling.** Use `steadyScroll()` for a sheet's body. With Compose's own scrolling, the field that is typed in moves when something above it changes its height. (`SteadyPlace.kt`)
- **Tapping into a long field** scrolls to where the cursor was before the tap, unless `followTap()` is around it. `keepVisible()` shows a whole element above the keyboard, not only the caret's line. (`IntoView.kt`)
- **Focus stays** with a field that something covers, and the keyboard with it. `Sheet` ends it; for anything else that opens over a screen use `endFocusBelow()`.
- **A tap elsewhere** doesn't take the focus from a field either. `endEditingOnTapOutside()` does, in a `Sheet`: what was tapped gets the tap as well, and another field takes the focus without the keyboard going.
- **Android 8 and older** focus the first field of a new window, which opens the keyboard. `FirstFocus.kt` prevents it in a `Sheet`; a new window of our own needs it too.

## Colours

- **Symptom:** the app closes when a list, tag or board has an odd colour.
- **Cause:** a string that Expo can't read as a colour throws while Compose draws.
- **Rule:** never pass a colour from the server, a file or the user straight to a view. `hexColor` (`src/ui/color.ts`) always gives a valid one; for lists, boards and tags it is `listColor` and `labelColor` (`src/ui/shownColor.android.ts`). In tests the mocks throw as well (`src/__tests__/helpers/nativeColors.ts`).

An icon in an `IconButton` keeps the old theme's colour when the phone turns dark, so give it its own (`src/ui/components/BarButton.android.tsx`).

## Text and icons

- **A title moves by about 2 dp when editing starts.** `Text` without a `typography` leaves out how Material spreads the line height. Shown titles take `bodyLarge`, fields `TITLE_TEXT` (`src/ui/theme.android.ts`).
- **Rows jump while icons load.** `Icon` has no size until its picture is there. Use `Glyph` (`src/ui/components/Glyph.android.tsx`).
- **A placeholder above its field.** The placeholder of a bare `BasicTextField` needs `FieldPlaceholder` (`src/ui/components/FieldPlaceholder.android.tsx`).
- **An animation that doesn't run.** `@expo/ui` ignores `graphicsLayer` with an animated value on Android. Use `AnimatedVisibility` (`src/ui/Screen.android.tsx`).
- **Pictures in Kotlin.** A release build gives only a resource name for a bundled image, not an address (`SwipeRowView.kt`). Check new images in a release build.

## Font size and configuration

- **React Native hears late.** `useWindowDimensions` learns of a new font size only when the app returns to the front. Use `useFontScale()` from the module.
- **A new font size or dark mode** must not restart the activity, or open drafts are gone. `plugins/withFontSizeChange.js` adds the font size to `configChanges`. A new display size or language still restarts it.
- **Look at everything at 2.0** as well (`ui.sh font`). Rows need a minimum height, not a fixed one, and a label with a value needs to wrap (`FormRow` in `src/ui/components/Form.android.tsx`).

## Dates and times

- **A date one day off.** Material's calendar works in UTC. Go through `src/ui/pickedDate.ts`.
- **The calendar jumps back to its month.** It begins anew with every other `initialDate`. Go through `useShownPick` (`src/ui/useShownPick.android.ts`).
- **Scrolling past the clock sets a time.** Material's dial takes every drag. `ClockField` takes only one that begins on the hand.
- **12 or 24 hours.** JavaScript's `Intl` knows the language's habit, not the phone's setting. Ask `hourCycle()` (`src/ui/hourCycle.android.ts`).

## WebView

The description of a card is a web page (`src/features/deck/editor/DescriptionEditor.android.tsx`).

- **Nothing scrolls under a finger on it** unless `nestedScrollEnabled` is false; the WebView would keep every touch.
- **Font size.** A WebView takes it on only when it is made, so its key contains the scale. It also enlarges only the text: the page's own sizes follow the scale we pass.
- **TalkBack** gets neither into a WebView inside Compose nor past it. For TalkBack the description is one element with the text, and its links are actions (`src/features/deck/CardDescriptionField.android.tsx`).
- **No WebView.** It can be missing, switched off or too old. If the page hasn't reported after 4 seconds, the description shows as plain text. Editing doesn't need it.

## TalkBack

- **Actions** belong on one element of a row. TalkBack offers those of the nearest element only (`SwipeRowView.kt`).
- **What a gesture does** needs a second way: `spokenActions()` puts it in TalkBack's menu.
- **`unspoken()`** goes last in the list of modifiers. It silences everything after it, a `clickable` too.
- **`turnedOff()`** is for things without an `enabled` of their own. Fading alone tells TalkBack nothing.
- **The edited title.** TalkBack stays on the element it was on when the field moves; `SpokenFocus.kt` takes it along.

## Older Android versions

The app runs from Android 7 (API 24). `lintDebug` ([Kotlin checks](development.md#kotlin-checks)) finds calls that a version lacks, but not different behaviour. Try sheets, text fields and the navigation bar with `emulator.sh start 24`: below Android 8 the buttons of the navigation bar are always white, so a `Sheet` puts a dark bar behind them (`SheetView.kt`).

## In the background

- **Timers stop** while another app, such as the browser of the sign-in, covers ours. Do what is due as soon as the app is in front again (`src/features/auth/browserLogin.android.ts`).
- **Swiped away in Recents,** the app ends without giving JavaScript time. Titles are therefore stored when the window loses the focus (`useCommitOnLeave` in `src/features/tasks/useTypedTitles.ts`).

## What Jest shows, and what it doesn't

Jest has no Compose. `src/__tests__/helpers/androidTree.ts` turns `@expo/ui`'s views into plain elements and has the helpers that press, type and go back; `modules/forgor-compose/__mocks__/index.ts` stands in for the module, and its header says how each view behaves. They check what a screen shows, passes on and stores.

They can't show focus, the keyboard, layout, scrolling, gestures, animations, what TalkBack really says, a WebView, or how long anything takes. The mocked list mounts every row, and its `scrollToKey` does nothing. For that use:

- **Kotlin unit tests** for rules that need no screen. Keep such rules in files without Compose, as in `Reorder.kt`, `SwipeMath.kt`, `TitleLines.kt`, `AddLines.kt` and `SteadyPlace.kt`.
- **`titleTyping.android.test.tsx`** (`src/features/tasks/__tests__/`) for typing while JavaScript is busy. It runs the real JavaScript against a port of `TitleLines.kt` with random keys. `TITLE_RUNS=600` tries more of them, `TITLE_SEED` others. **Other seeds can fail**, so a failure there needn't be your change: compare with the commit before it. These fail with the usual 50 runs; they look like the accepted faults, but weren't traced:
  - `TITLE_SEED=5`: `P2S<<<<t<2<<<P#` in "Scheduled"; `11`: `B<~-T<t-C|32<3y|x1#` in the two lists that a sync deletes from; `123`: `T21<🎉3<<#` in "Scheduled with Overdue". They store something else than on time, or show less than is stored.
  - With `TITLE_PASTES=0` also `3` (a list that a sync deletes from), `42`, `999` and `4242`, in one to three smart lists each.

  After changing what titles do, make the shared cases again with `UPDATE_TITLE_CASES=1 npx jest --selectProjects android titleTyping` and run the Kotlin tests on them.
- **The emulator** for the rest: see [Typing and dragging](development.md#typing-and-dragging).
