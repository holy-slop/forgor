# Android findings for the Reminders spike

**All six Android flows passed in [run 49571227331](https://github.com/oskardotglobal/expo-ui-reminders-spike/actions/runs/49571227331).**
Inline editing, Return to create a sibling, blank Return to delete it, + Task and both Done targets
work on the sample list. Reminders-style gestures remain the main gap. A Compose-specific menu is
feasible in TypeScript. Swiping and drag-to-reorder would need additional native integration.

Android selects `src/ui/universal/UniversalTaskListScreen.tsx` through `TaskListScreen.android.tsx`.
The screen imports controls from `@expo/ui` (58.1.2, Expo SDK 58) and shares the unchanged tree,
reducer, sample data and 500-task generator in `src/model/` with iOS.

## Interaction results

| Interaction | Android implementation | Verdict |
|---|---|---|
| Nesting and collapse | Rows from `flattenVisible`, with ▾ and ▸ buttons | **Works** through four levels |
| Complete a task | Material checkbox, then 1.5 seconds before the row disappears | **Works** with default Material visuals |
| Show completed | Separate Done text and checkbox | **Fixed** in flow 02. Label reveals completed rows, box hides them |
| Inline editing | Keyed `TextInput`, Return submits and opens the next sibling | **Fixed** in flow 04, including blank Return |
| Add a task | Header + Task appends a top-level row and opens the same editor | **Fixed** in flow 07, including blank Return |
| Indent and outdent | ⇥ and ⇤ buttons per row | **Works as a substitute** for drag or keyboard actions |
| Swipe actions | Explicit delete button | **Substitute** for deletion only |
| Context menu | Visible row buttons | **Substitute**. Long-press needs the Compose API |
| Reorder or reparent by drag | No move callback on the universal list | **Unavailable**. Indent and outdent cover only some moves |
| 500 tasks | Recycling enabled | **Works** in the sampled flings. See performance caveat below |
| Appearance | Two hosts in a React Native flex container, Material controls, hard-coded colors | **Prototype**. Crowded deep rows and incomplete dark mode |

## Editing and completion

In [run 49561651257](https://github.com/oskardotglobal/expo-ui-reminders-spike/actions/runs/49561651257)
a single tap on a title caused the HUD to jump from `startEditing` to `blurEdit`. A new blank task
disappeared immediately because the reducer deletes empty titles on blur. Enter then toggled Done.

Two details of the installed SDK explain why treating every focus notification as an edit boundary
is unsafe. See `@expo/ui/src/universal/TextInput/index.android.tsx` and the Android implementation in
`textfield/TextFieldShared.kt`.

- The [universal input](https://docs.expo.dev/versions/v58.0.0/sdk/ui/universal/textinput/) maps
  every false focus notification to `onBlur`. Compose registers the focus listener and requests
  autofocus in a launch effect. An initial unfocused notification can therefore precede focus.
  The HUD alone cannot establish the exact native event order.
- Android runs the default Next action, which can move focus, **before** sending the text to JS.
  The destination sibling does not exist until the reducer handles that text.

In `b71bb1a` each editor accepts blur only after gaining focus and ignores blur after submission.
The Done IME action avoids Next traversal. The reducer chooses the sibling, whose keyed editor
requests autofocus. Selection starts at the end of the existing title. A JS draft per uid supplies
text on a real blur and when switching directly to another task.

### Where taps and focus went

The [next run](https://github.com/oskardotglobal/expo-ui-reminders-spike/actions/runs/49567664153)
isolated two layout problems on the 1080 × 2400 emulator.

- **Done.** Both targets were clickable in `02-completion.hierarchy.json`. Their centers were at
  y = 96 px, inside the system status bar (y = 0–128 px). Tapping the label left the HUD at
  `10 rows · setCompleted`. Padding on the content-sized host had left the header under system UI.
  In `9ddf00c`, the outer container reserves `StatusBar.currentHeight` before laying out the host.
  The new bounds are y = 161–287 px for both targets.
- **Keyboard.** Flow 04 saved “Coffee beans ground” and reached `12 rows · submitEdit`. Flow 07
  reached `12 rows · addAtEnd`. The keyboard covered the window from about y = 1517 px, while
  the list still extended to y = 2400 px. Both tests failed to find a visible new field.
  [KeyboardAvoidingView](https://docs.expo.dev/guides/keyboard-handling/) now reduces the space
  available to the list when the keyboard opens.

The [labelled checkbox](https://docs.expo.dev/versions/v58.0.0/sdk/ui/universal/checkbox/) assigns
the test ID to the inner box and the toggle handler to the parent in
`@expo/ui/src/universal/Checkbox/index.android.tsx`. The earlier optional tap on the box cannot
establish a bug in the label API. The screen now uses explicit pressable text
(`show-completed-label`) and a checkbox (`show-completed`) sharing the same flag. Flow 02 tests
each separately. Screen reader grouping of the two targets remains untested.

### Short and large lists

The [universal ScrollView](https://docs.expo.dev/versions/v58.0.0/sdk/ui/universal/scrollview/)
keeps short lists mounted. That lets Compose focus a newly inserted field even when it starts below
the keyboard edge. Above 32 visible rows the screen uses `List.ForEach` with recycling. The cutoff
is a prototype choice. Crossing it remounts the container and can reset scroll position. The
universal list has no scroll-to-index API, so adding a task far outside its rendered window can
still require manual scrolling.

## Universal API gaps and Compose options

Checked the SDK 58 [Compose catalog](https://docs.expo.dev/versions/v58.0.0/sdk/ui/jetpack-compose/)
against `node_modules/@expo/ui/build/jetpack-compose/` (`index.d.ts`, `modifiers`, `DropdownMenu`,
`LazyColumn` and `LazyItems`). These are API findings only. The Android screen still uses universal
controls.

| Interaction | Expo UI 58.1.2 surface | Implementation path |
|---|---|---|
| Long-press menu | [Controlled DropdownMenu](https://docs.expo.dev/versions/v58.0.0/sdk/ui/jetpack-compose/dropdownmenu/) and [combinedClickable](https://docs.expo.dev/versions/v58.0.0/sdk/ui/jetpack-compose/modifiers/) are exported | **No Kotlin required.** Put the modifier on the trigger. Keep short tap for editing, set the open uid on long press and clear it on dismiss or selection. Key by task uid so a recycled slot cannot inherit an open menu. |
| Swipe actions | No `SwipeActions`, `SwipeToDismissBox` or `anchoredDraggable` binding. Pager drag callbacks belong to the pager | **Native integration required** for row gestures. Wrap Material [SwipeToDismissBox](https://developer.android.com/develop/ui/compose/touch-input/user-interactions/swipe-to-dismiss) in Kotlin for directional full swipes. A tray that stops open for multiple buttons would need [anchored dragging](https://developer.android.com/develop/ui/compose/touch-input/pointer-input/drag-swipe-fling) or equivalent. |
| Drag-to-reorder | [LazyColumn.Items](https://docs.expo.dev/versions/v58.0.0/sdk/ui/jetpack-compose/lazycolumn/) has keys, recycling and sizing but no `onMove`. Position and offset modifiers cannot track a drag | **Native integration required** for lift, drag feedback, edge scrolling and drop targeting. Bridge a reorderable list or implement this in Kotlin. Pass the original visible rows, source index and destination **before removal** to the existing `flatMove` action. |

The [universal list](https://docs.expo.dev/versions/v58.0.0/sdk/ui/universal/list/) also lacks
`onDelete`. There is no universal equivalent for the SwiftUI toolbar, keyboard accessory,
navigation title or symbol transitions used on iOS. Android icons require vector assets, so the
prototype uses text glyphs. The fixed header and scrolling list rely on React Native flex because
the universal row and column have no shared weight API.

## Verification and evidence

The [Android workflow](../.github/workflows/android-emulator.yml) runs Expo prebuild, a debug-signed
release build and Maestro on an API 35 x86_64 Pixel 6 emulator. The runner uploads evidence even
when a flow fails. Check `flows-summary.txt` and the individual Maestro logs alongside screenshots.

- [49555783598](https://github.com/oskardotglobal/expo-ui-reminders-spike/actions/runs/49555783598)
  built in 721 s. Some flows tapped by ID and then by text, toggling twice.
- [49561651257](https://github.com/oskardotglobal/expo-ui-reminders-spike/actions/runs/49561651257)
  built in 481 s. Single taps reproduced the editing failure. The original screenshots in
  [screenshots/android](screenshots/android/) include `01a-nested-expanded.png`,
  `01b-trip-collapsed.png`, `02b-just-checked.png`, `05b-indented.png`, `08a-500-loaded.png`,
  `08b-mid-fling.png` and `09-look-dark.png`.
- [49567664153](https://github.com/oskardotglobal/expo-ui-reminders-spike/actions/runs/49567664153)
  built `b71bb1a` in 453 s. The job succeeded. Flows 01, 05 and 08 passed. New mandatory assertions
  in 02, 04 and 07 failed. See `02-completion--final.png`, `04-inline-edit--final.png` and
  `07-add-task--final.png` in that run's artifacts.
- [49571227331](https://github.com/oskardotglobal/expo-ui-reminders-spike/actions/runs/49571227331)
  built `9ddf00c` in 686 s. The job succeeded and all six flows exited 0 with the same assertions.
- [49576017801](https://github.com/oskardotglobal/expo-ui-reminders-spike/actions/runs/49576017801)
  built the same app after the documentation push. The job succeeded but all six flows timed out
  at startup. The initial screenshot (`00-launch.png`) and every final hierarchy showed a Pixel
  Launcher error dialog covering the app. The shared Android launch flow now captures and closes
  only that specific dialog. A failure in the app still blocks the test. The runner also emits a
  workflow warning for each failed flow.

The following screenshots come from the passing run 49571227331.

| Flow | Evidence |
|---|---|
| 02 completion | [Tapping Done shows Bread and Call the dentist](screenshots/android/02d-show-completed-on.png). [Tapping the box hides both](screenshots/android/02e-show-completed-off.png). |
| 04 inline edit | [Append “ ground”](screenshots/android/04b-typed.png), [open a sibling](screenshots/android/04c-return-new-sibling.png), [save Oat milk](screenshots/android/04d-second-sibling.png), then [remove the blank sibling](screenshots/android/04e-empty-return-deleted.png). The row count goes 11 → 12 → 13 → 12. |
| 07 add task | [Type Submit expense report](screenshots/android/07b-typed.png), [commit it and open a sibling](screenshots/android/07c-added-committed.png), then [delete only the blank row](screenshots/android/07d-empty-return-deleted.png). The saved task remains at the end of the list. |

### Performance and limits

The baseline 500-task load took 117–159 ms to commit and 0.5–1.5 ms to flatten. The JS frame rate
dipped to 14–19 fps. In run 49571227331, the HUD showed 385 visible rows, a 57 ms commit,
28.6 ms to flatten and a minimum of 13 fps. Mid-fling screenshots showed no blank rows.
The shared runner uses software rendering and these timings vary too much to infer a speedup.
Device performance, keyboard continuity during hand-off and editing outside the visible window
of a large list still need separate testing.

## Requests outside the Android scope

None for the universal spike. Native bindings and additional dependencies are outside its scope.
