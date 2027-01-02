# SwiftUI and `@expo/ui`

Read before UI work on iOS, together with [UI preferences](ui-preferences.md). For Android read [Compose and `@expo/ui`](compose-ui.md) instead.

## SwiftUI List rows

- Give every `Button` in a multi-button List row `buttonStyle('borderless')` or `buttonStyle('plain')`. With automatic styling one tap can fire every button in the row, including Discard.
- Keep destructive actions limited to their labels even when shown alone.
- `src/__tests__/buttonRows.test.ts` is only a narrow same-file syntax guard; it misses composed, mapped or aliased buttons. Audit the rendered row and have each tap checked on the iPhone: Show/Copy must never discard, Move Results/Retry Move must never dismiss, Retry must never revert.
- A borderless button reacts only on its label: make a row-wide button full width.

## `@expo/ui` quirks

Checked on `@expo/ui` 58.2.x. Re-check on every SDK upgrade.

### Missing

Focus binding (`.focused`/`FocusState`), `draggable`/`dropDestination`/drag gestures and a wrapping row (both come from [the add-on](#the-add-on-modulesnative-drag)), `onKeyPress`, `.transition`, `sensoryFeedback`, `listSectionSeparator`. Scrolling a List to an off-screen draft row: the `scrollPosition(state)` and `id()` modifiers type-check on a `List` (checked in 58.2.1: `build/swift-ui/modifiers/scrollPosition.d.ts`, `List`, `ScrollView`; its docs name only `ScrollView`, lazy stacks and `scrollTargetLayout`), but natively `scrollPosition` is SwiftUI's `.scrollPosition(id:)` over a `String` id, and `List.ForEach` rows are identified by `childIdentity` (tagged with their `itemKey`, `ios/ListForEachView.swift`), not by an `id()` in the row. There is no `scrollTo`/`ScrollViewReader` equivalent. So there is no supported way to scroll a List to a row, and a draft added off screen is not scrolled into view; it keeps its place until it appears or the entry is cancelled. `environment` takes only editMode, colorScheme, locale and timeZone.

### Behaviours that look like bugs

- `Button` ignores `systemImage` unless it also has a `label`; put an `Image` child inside instead.
- `listRowInsets` sets every edge you leave out to **0**.
- Wrapping a row in `ContextMenu` silently disables `List.onMove` drag. A long press is for dragging, so row actions live in swipes, menus or sheets.
- `Text` testIDs don't reach the iOS accessibility tree; `Button` testIDs do. An outer `testID` propagates to every element inside it, so put IDs on the controls themselves.
- The recycling `List.ForEach` (the default) keys rows by slot (`index % capacity`), not by key, so a focused editor remounts (and the keyboard dips) when its index changes. Home passes `recycling={false}`. With recycling, keep rows memoised with stable callbacks or scrolling janks. Task lists and boards use `DragRows` instead.
- `List.ForEach` adds the native `onDelete` only when `onDelete` is passed, so swipe to delete appears only then.
- The `offset` modifier is layout-neutral: it moves the drawing, not the frame (the completion circle's 2 pt nudge uses it).
- Toolbar items attach to **each sibling** of `Toolbar.Content` inside `<Toolbar>`: keep the screen's views in one container (a `ZStack`) beside it, or every item repeats once per sibling (doubled buttons, sheets mounted twice).
- In Columns a horizontal swipe turns the page, so swipe actions exist only in List view.
- Adding or removing a modifier on a `List` or `ScrollView` resets its content. Keep the modifier there and switch it off (`dragContainer`'s `enabled`).
- Alert buttons are absent from the simulator accessibility tree, and XCTest hides the multi-select toolbar icons and reads "Done Date" / "Done Move to List": verify those with VoiceOver.

### Techniques that work

- **Keyboard hand-off between rows** (`useKeyboardHandoff`, `EditableTitle`, `CardEntry`):
  - the `TextField` uses `axis="vertical"`, and a `"\n"` in `onTextChange` means Return (`onSubmit` resigns first responder);
  - `onTextChange` is a `'worklet'` (`src/ui/returnKey.ts`, `useReturnKey`, needs `react-native-worklets`): `@expo/ui` runs it synchronously on the UI thread inside the native text update, so the `"\n"` is stripped (and the U+200B put back) before it is drawn; JS hears about it through `scheduleOnRN`. A plain JS `onTextChange` draws the newline and jumps back a round trip later. The title fields use it: `EditableTitle` in rows, and the title in the card sheet. Add Subtask and Add Tag use the add-on's [`EntryField`](#entryfield);
  - the field reports only its new text, also for a paste. So the worklet keeps the text before the edit in a second native state (`before` in `useFieldState`) and compares (`brokenText`): several lines in one change are a paste, whatever else has a `"\n"` is Return. Code that writes `text` has to write `before` too. The rows between the first and the last pasted line never get a field, and the first one's stays until the last one has the focus. SwiftUI's `List` makes only rows near the screen: if the last one is far below it, no field takes over, so after the 800 ms the title is stored and the keyboard goes;
  - the old field stays mounted ("retiring") until the new one reports focus, with an 800 ms fallback (`createRetirement` in `src/ui/fieldRetirement.ts`, shared by `useKeyboardHandoff` and `CardEntry`);
  - a blank new row whose field doesn't report the focus within those 800 ms is blurred and goes 800 ms later (`useKeyboardHandoff`). It must not go at once: when the first keyboard takes long, the field already has the focus and JS hasn't heard of it, so `@expo/ui` doesn't blur it on unmount either, and UIKit crashes the app ("The first responder contained inside of a deleted section or item refused to resign", `-[UICollectionView _resignOrRebaseFirstResponderViewWithIndexPathMapping:]`). `blur()` only asks for it, hence the wait. A new card has no such deadline;
  - no `autoFocus`: an `onAppear` modifier calls `setSelection(end, end)` and then `focus()`, because `TextField` only applies a selection that changes after its first render; the focus report repeats `setSelection(end, end)` as a safety net;
  - an empty field holds a zero-width space (U+200B), so Backspace on an empty row is detectable and the caret sits on the text line; strip it from every value read. The placeholder is a single space, not empty;
  - **the caret has to be put behind that U+200B** when the worklet writes it into an emptied field. SwiftUI lays the text out with the selection it had, 0, and at 0 UIKit's Backspace deletes nothing and sends no event. So the worklet also writes the field's `selection` state (`putCaretBehindZwsp` in `src/ui/lineEdit.ts`). `@expo/ui` takes up a selection only if it differs from the last one it saw, which is often the same 1, so start and end are one number that never comes twice, and the field cuts it to the text it has by then: always a caret at the end, never a selection of letters typed meanwhile. A new row starts with the U+200B and the caret behind it, so there Backspace worked all along;
  - **check at every update of `@expo/ui`**: this depends on the order of two `onChange` handlers in `StatefulSelectableTextField` (TextFieldView.swift). The one for the text drops the selection, and the one for the selection then sets the caret. In the other order the caret would stay in front and Backspace in an emptied title would silently do nothing again. Jest can't see that; try it in the app;
  - a letter typed right behind (mostly within 10 to 40 ms, at most 119 in the logs) the Backspace that empties a title can get lost: SwiftUI's next layout pass puts the U+200B over it. It did so before the caret was moved as well;
  - **a held Backspace** (measured in the simulator, iOS 26.5): the first repeat after 0.5 s, then one every 0.1 s by letter, after about 20 of them every 0.35 s by word. Once UIKit finds nothing in front of the caret it stops, and doesn't go on when the caret moves later. `putCaretBehindZwsp` uses that: when a held key has emptied the title it moves the caret only after 0.5 s, with the UI runtime's own `setTimeout`, so a busy JS thread doesn't delay it;
  - a tap exactly on the left edge of an emptied title still puts the caret in front of the U+200B. A tap anywhere else in it doesn't.
- **Hiding the line a plain list draws above its first row:** `listRowSeparatorTint('clear')` on the rows (plus `listRowSeparator('hidden')`). Inset-grouped also hides it but shifts the content about 35 pt down and 16 pt right.
- **Title in the bar after scrolling:** `onGeometryChange` on the heading row. A module-level factory, created in a `useState` initializer, records the resting `y` and reports when the row is above it.
- **React Compiler lint** (`react-hooks/refs`, `react-hooks/immutability`) rejects reading or writing refs during render. Read refs only inside event handlers, and build stateful handlers with a module-level factory in a `useState` initializer.

## The add-on `modules/native-drag`

Our own Swift code, for what `@expo/ui` can't do. The comments in `modules/native-drag/index.tsx` describe its interface. After a change to its Swift code, start the [Swift tests](development.md#swift-tests) and a [new Forgor Dev build](development.md#install-it) on its branch; neither starts by itself.

### Dragging

- **The modifiers stay registered for good.** `ViewModifierRegistry` is one table for the whole app. If the module unregistered them in `OnDestroy`, a reload could remove what the new module has just registered, and dragging would stop without an error until the app is restarted.
- **Why not the system's reordering.** `List.ForEach onMove` only reports the gap between two rows: no level, no other column. iOS 27's new reordering API names the column too, but no level and no empty column, and it can't turn pages. It also stops working when SwiftUI's own `dragContainer` is added (ours only shares the name). `List`'s reordering also takes the touch from `.draggable`. Home and Board Settings still use `onMove`, which is enough there.
- **A row's button blocks an ordinary long press**, because it reacts as soon as the finger is down. `RowPress` therefore can't be prevented by other gesture recognisers.
- **Lifting a row cancels the touch's other recognisers** (`cancelOtherGestures`). Otherwise letting go taps the row.
- **Every row of a `DragRows` is mounted**, not only those near the screen. Give rows stable props and callbacks and memoise them (`TaskRow`, `CardRow`), or each change renders the whole list. Mounted doesn't mean on screen: use `onAppear` for that. `EditableTitle` registers its field only then, because a registered field that gets no focus ends the new row's edit.
- **A row has one root view.** `DragRows` passes on only the first child, and that view's insets and swipe actions reach the `List`.
- **SwiftUI's `scrollPosition` doesn't notice the page turns of a drag.** `useCardDrop` selects the column 0.5 s after the drop; selecting it while the page still turns makes it jump. The Columns view is a paging `ScrollView` (`ColumnPager`) and not a paged `TabView`, so that a drag can turn its pages.

### EntryField

- **Return empties the field at once.** The submitted text is then only drawn in front of the cursor until its row is there, so it moves into the row without a gap. The row is there when `entries` grows. If the entry adds nothing, the update after `onSubmit` ends the wait. After 0.5 s the text goes in any case.
- **Don't take the text out of the field later instead.** While `text` is assigned, UIKit handles the keys that are still waiting, so with fast typing two entries were joined into one.
- **Don't call `clear()` after a submit.** It arrives late and can delete the first letters of the next entry. It is for text that was not submitted, for example after a tap on a suggested tag.
- `onChangeText` reports edits only, not that Return emptied the field. Reset your copy of the text in `onSubmit`.
- Both sheets' fields go through `useEntryField` (`src/ui/details/useEntryField.ts`). It adds one entry per pasted line, and knows which text was used while `clear()` is still on its way. On the phone it never gets any: UIKit has replaced the line breaks by then, so a paste is one entry. The owner is fine with that.

### Ending editing by a tap outside

`endEditingOnTapOutside()` on a text field ends its editing when something else in the same sheet or screen is tapped; the tapped control still works. Don't use `onTapGesture` on a `Form` or `List` for this: it competes with the rows' own controls. A tap on another text field needs nothing, since the focus moves there anyway.
