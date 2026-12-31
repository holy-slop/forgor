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

Focus binding (`.focused`/`FocusState`), `draggable`/`dropDestination`/drag gestures, `onKeyPress`, `.transition`, `sensoryFeedback`, `listSectionSeparator`. Scrolling a List to an off-screen draft row: the `scrollPosition(state)` and `id()` modifiers type-check on a `List` (checked in 58.2.1: `build/swift-ui/modifiers/scrollPosition.d.ts`, `List`, `ScrollView`; its docs name only `ScrollView`, lazy stacks and `scrollTargetLayout`), but natively `scrollPosition` is SwiftUI's `.scrollPosition(id:)` over a `String` id, and `List.ForEach` rows are identified by `childIdentity` (tagged with their `itemKey`, `ios/ListForEachView.swift`), not by an `id()` in the row. There is no `scrollTo`/`ScrollViewReader` equivalent. So there is no supported way to scroll a List to a row, and a draft added off screen is not scrolled into view; it keeps its place until it mounts or the entry is cancelled. `environment` takes only editMode, colorScheme, locale and timeZone.

### Behaviours that look like bugs

- `Button` ignores `systemImage` unless it also has a `label`; put an `Image` child inside instead.
- `listRowInsets` sets every edge you leave out to **0**.
- Wrapping a row in `ContextMenu` silently disables `List.onMove` drag (long press is drag). Row actions live in swipes, menus or sheets.
- `Text` testIDs don't reach the iOS accessibility tree; `Button` testIDs do. An outer `testID` propagates to every element inside it, so put IDs on the controls themselves.
- The recycling `List.ForEach` (the default) keys rows by slot (`index % capacity`), not by key, so a focused editor remounts (and the keyboard dips) when its index changes. Boards and Home pass `recycling={false}`. With recycling, keep rows memoised with stable callbacks or scrolling janks.
- `List.ForEach` adds the native `onDelete` only when `onDelete` is passed, so swipe to delete appears only then.
- The `offset` modifier is layout-neutral: it moves the drawing, not the frame (the completion circle's 2 pt nudge uses it).
- Toolbar items attach to **each sibling** of `Toolbar.Content` inside `<Toolbar>`: keep the screen's views in one container (a `ZStack`) beside it, or every item repeats once per sibling (doubled buttons, sheets mounted twice).
- In Columns, the paged `TabView` wins the horizontal swipe, so swipe actions exist only in List view.
- Alert buttons are absent from the simulator accessibility tree, and XCTest hides the multi-select toolbar icons and reads "Done Date" / "Done Move to List": verify those with VoiceOver.

### Techniques that work

- **Keyboard hand-off between rows** (`useKeyboardHandoff`, `EditableTitle`, `CardEntry`):
  - the `TextField` uses `axis="vertical"`, and a `"\n"` in `onTextChange` means Return (`onSubmit` resigns first responder);
  - `onTextChange` is a `'worklet'` (`src/ui/returnKey.ts`, `useReturnKey`, needs `react-native-worklets`, bundled in Expo Go): `@expo/ui` runs it synchronously on the UI thread inside the native text update, so the `"\n"` is stripped (and the U+200B put back) before it is drawn; JS hears about it through `scheduleOnRN`. A plain JS `onTextChange` draws the newline and jumps back a round trip later. Every Return-submitting field (`EditableTitle`, `TagCombobox`, `FieldText`, the card title) uses it;
  - the field reports only its new text, also for a paste. So the worklet keeps the text before the edit in a second native state (`before` in `useFieldState`) and compares (`brokenText`): several lines in one change are a paste, whatever else has a `"\n"` is Return. Code that writes `text` has to write `before` too. The rows between the first and the last pasted line never get a field, and the first one's stays until the last one has the focus. SwiftUI's `List` makes only rows near the screen: if the last one is far below it, no field takes over, so after the 800 ms the title is stored and the keyboard goes;
  - the old field stays mounted ("retiring") until the new one reports focus, with an 800 ms fallback (`createRetirement` in `src/ui/fieldRetirement.ts`, shared by `useKeyboardHandoff` and `CardEntry`);
  - no `autoFocus`: an `onAppear` modifier calls `setSelection(end, end)` and then `focus()`, because `TextField` only applies a selection that changes after its first render; the focus report repeats `setSelection(end, end)` as a safety net;
  - an empty field holds a zero-width space (U+200B), so Backspace on an empty row is detectable and the caret sits on the text line; strip it from every value read. The placeholder is a single space, not empty.
- **Hiding the line a plain list draws above its first row:** `listRowSeparatorTint('clear')` on the rows (plus `listRowSeparator('hidden')`). Inset-grouped also hides it but shifts the content about 35 pt down and 16 pt right.
- **Title in the bar after scrolling:** `onGeometryChange` on the heading row. A module-level factory, created in a `useState` initializer, records the resting `y` and reports when the row is above it.
- **React Compiler lint** (`react-hooks/refs`, `react-hooks/immutability`) rejects reading or writing refs during render. Read refs only inside event handlers, and build stateful handlers with a module-level factory in a `useState` initializer.

### Drag and nesting

- `List.ForEach onMove` only reports the gap between two rows. `applyFlatMove` maps it to a parent: a drop between a task and its first subtask nests it there; a drop next to a top-level task outdents it. It cannot make the first subtask of a task, or change a task's level where it sits; hence swipe Indent/Outdent.
- A native `.draggable`/`.dropDestination` modifier compiled in Spike 1 but `List`'s own reorder drag took the gesture. Real drop-to-nest needs a native module and a development build (see [deferred features](features.md#limits-and-deferred-features)).
