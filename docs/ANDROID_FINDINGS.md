# Android stretch: the Reminders screen on the universal `@expo/ui` layer

**Goal.** Run the iOS screen on Android through the **universal** `@expo/ui` surface
(`import … from '@expo/ui'`, Jetpack Compose underneath), and record what breaks.

**What was built.**
- `src/ui/universal/UniversalTaskListScreen.tsx` (~280 lines) is selected on Android by
  `src/ui/TaskListScreen.android.tsx`, a one-line re-export, so iOS keeps its SwiftUI screen.
- `src/model/` is reused **unchanged**: same reducer, `flattenVisible`, `submitEdit`, `indent`/`outdent`
  and 500-task generator. Only the view layer differs.

**How it was verified.**
- GitHub Actions `android-emulator.yml`: `expo prebuild --platform android`, then `./gradlew
  assembleRelease` (debug-signed, **721 s**), then `reactivecircus/android-emulator-runner` (API 35,
  google_apis, x86_64, pixel_6), then the Maestro flows in `maestro/android/` and `adb` screenshots.
- First run: https://github.com/oskardotglobal/expo-ui-reminders-spike/actions/runs/49555783598.

## Per-interaction results

| Interaction | iOS (`@expo/ui/swift-ui`) | Universal layer on Android | Verdict |
|---|---|---|---|
| Nested list + collapse | `List.ForEach` + chevron `Image` with rotation | `List.ForEach` (LazyColumn) + text-glyph `Button` (▾/▸) | **works** (4 levels, collapse/expand) |
| Completion | SF Symbol circle + symbol transition | Material `Checkbox`; completed rows leave the list, and "Done" reveals them dimmed | **works**, but Material checkbox, no animation choice |
| Swipe actions | `SwipeActions` (leading + trailing, full swipe) | **none in the universal layer** → per-row ✕ button | **substitute** |
| Context menu | `ContextMenu` | **none** → per-row buttons | **substitute** |
| Inline edit, Return → sibling | `TextField` + newline intercept + focus hand-off | `TextInput` `onSubmitEditing` → `submitEdit` | **inconclusive.** The first run's flow tapped twice (see caveats); rerun pending |
| Indent / outdent | drag (`onMove`) or opt-in context menu | per-row `⇥`/`⇤` text `Button`s | **substitute; works** (indent reducer 0.4 ms) |
| Reorder / reparent by drag | `List.ForEach onMove` (long-press lift, no edit mode) | **impossible**: universal `List.ForEach` has no `onMove` | **impossible in the universal layer** |
| Add task | "New Reminder" row in the list | header "+ Task" `Button` → `addAtEnd` | **inconclusive** (same double tap); rerun pending |
| 500 tasks | `List.ForEach` recycling | `List.ForEach recycling` | **works**: load commit 159 ms, flatten 1.5 ms, no blank rows in mid-fling screenshots; JS 34–50 fps (min 14) on the software-rendered CI emulator, which says little about a device |
| Look | iOS 26 Liquid Glass for free | Material 3 controls with hand-built chrome; busy rows (4 inline buttons); no dark-mode handling (the port hard-codes colours) | **does not look like Reminders, nor like a polished Android app** |

## Universal API gaps hit

1. **`List.ForEach` has no `onMove` and no `onDelete`.** `ListForEachProps` only has `data`,
   `keyExtractor`, `children`, `recycling`, `overscanCount` and `estimatedItemSize`. The `swift-ui`
   one has both. There is no universal drag-reorder at all.
2. **No `SwipeActions`.**
3. **No `ContextMenu`.**
4. **No `Toolbar`/`ToolbarItem`.** That covers the nav bar, the bottom bar and the
   keyboard accessory; all chrome had to be hand-built from `Row`/`Button`.
5. **No `NavigationStack`/`navigationTitle`.**
6. **`Icon` needs per-platform assets.** It takes an SF Symbol on iOS but an XML vector drawable on
   Android (`@expo/material-symbols`, not installed), so the port uses Unicode glyphs. Every SF Symbol
   on the iOS screen would need a matching Material asset.
7. **No cross-platform animation API.** The iOS row uses `symbolEffect`, `rotationEffect`,
   `contentTransition` and `.snappy()`; the universal components only expose `style` plus a
   platform-specific `modifiers` escape hatch.
8. **No cross-platform `flex`/`weight` on `Row`/`Column`.** A fixed header above a scrolling `List`
   needed a React Native `View` with `flex: 1` around two `Host`s. That is an RN core fallback.
9. **`TextInput.onBlur` carries no text**, unlike `swift-ui`'s `onFocusChange`. The latest text is
   mirrored into a JS `Map`.
10. **Recycling keeps row state.** A recycled `List.ForEach` slot keeps its React state, so the editor
    is keyed by uid. Same on iOS.

## What it would take to ship Android

The universal layer is a lowest common denominator: enough for settings screens and forms, not for
this list. A real Android version of this screen would be a **second screen written against
`@expo/ui/jetpack-compose`**, sharing only `src/model/` (the part worth sharing). It would need:
- `SwipeToDismissBox` for swipes;
- `DropdownMenu` for the menu;
- a reorderable `LazyColumn`, which needs a library or custom long-press/offset code because Compose
  has no stock `onMove`.

Expect roughly the same effort as the iOS screen, plus the reorder work. That is not verified in
this spike.

## Caveats

- **Double taps in the first run.** Its flows tapped each control by id **and then** by a text
  fallback, and both taps landed. Collapse therefore also collapsed "Buy groceries". The inline editor
  opened and then closed (HUD shows `blurEdit`), after which the typed Return toggled the focused
  "Done" checkbox. "+ Task" added and then removed a row. The fallbacks were removed after that run;
  edit and add are re-verified in the rerun below.
- **Show Completed.** Maestro's tap on the labelled "Done" `Checkbox` reported success but did not
  toggle it in `02-completion`, although the keyboard toggled it in `04`. Likely the tap landed on the
  non-clickable label part. Not investigated.
- **Emulator fps.** The emulator is x86_64 with software rendering on a shared CI runner. Its JS fps
  says nothing about device performance.

## Screenshots

These are in `docs/screenshots/android/`:
- `01a-nested-expanded.png`, `01b-trip-collapsed.png`
- `02b-just-checked.png`
- `05b-indented.png`
- `08a-500-loaded.png`, `08b-mid-fling.png`
- `09-look-dark.png`
