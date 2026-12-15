# Spike report: Apple Reminders–style nested task list with Expo UI

**Question.** Can Expo UI (`@expo/ui`) deliver an Apple Reminders–quality nested task list on iOS
without a lot of custom native code? This decides whether the Nextcloud Tasks + Deck client is
built in Expo or in native SwiftUI.

**Setup.**
- **Stack:** Expo SDK 58.1.3, `@expo/ui` 58.1.2, React Native 0.88.2, React 19.3, TypeScript 6.0.
- **iOS target:** deployment target iOS 26.0.
- **Builds:** development build config with `expo-dev-client` and a local Expo module.
- **Where it ran:**
  - (a) the developer's own iPhone (iOS 26) through **Expo Go**, with dev-mode JS;
  - (b) an iOS 26 simulator on GitHub Actions `macos-26`, with a Release build, Maestro flows, an
    XCUITest drag driver, and `xcrun simctl io booted screenshot`;
  - (c) an Android API 35 emulator on GitHub Actions, running the universal layer.
- **Why CI:** the spike machine is Linux with no Xcode, so every simulator run happened in CI.
- **Code:**
  - `src/model/`: the pure tree model, with 58 Jest tests.
  - `src/ui/`: the screen.
  - `modules/ui-extras/`: the custom Swift module.

---

## 1. Verdict

**GO for Expo UI on iOS, conditionally.** Every required interaction was built with `@expo/ui/swift-ui`
as shipped, with **zero lines of custom native code on the product path**. The developer confirmed
the result on their own iPhone: it looks like Reminders, swipes work, the keyboard no longer drops
while editing, and "drag and drop is clean".

There were two catches. Both cost time, and both are the kind of problem a team will hit again:

1. **Focus control is missing.** Expo UI has no `.focused`/`FocusState` binding. The Reminders
   behaviour "Return creates the next row and keeps typing" took a non-obvious ~40-line JS
   workaround to stop the keyboard dropping and reappearing.
2. **Gestures conflict.** `ContextMenu` and `List` drag-to-reorder both want the long-press. You
   can't have Reminders' long-press menu *and* lift-to-drag on the same row. We kept drag.

Custom Swift was written only for **optional** extras:
- drop-onto-a-row-to-nest (`draggable`/`dropDestination` are not wrapped by Expo UI);
- a CADisplayLink frame monitor for measurement.

The extension point (`ViewModifierRegistry`) is small and worked the first time it compiled in CI.

The **universal** `@expo/ui` layer cannot carry this screen to Android: no swipe actions, no context
menu, no reorder, no toolbar, no nav title. The port compiled and ran on an API 35 emulator, and the
nested list, collapse, checkboxes, indent/outdent buttons and 500-task scrolling work. Inline
editing does not: the `TextInput` in a list row loses focus the moment it mounts, which also breaks
"add task". It looks like a Material form, not like Reminders. If Android matters, plan a second screen on
`@expo/ui/jetpack-compose` that shares only `src/model/`. See `docs/ANDROID_FINDINGS.md`.

Performance with 500 tasks: <!-- TODO(ci): fill from release HUD numbers --> see section 5.

---

## 2. Interaction matrix

"As-is" means it was built from `@expo/ui/swift-ui` components and modifiers with no native code.
Times are approximate wall-clock times from the session log. They include diagnosis but not CI wait.

| # | Interaction | Works with Expo UI as-is? | Custom Swift module needed? | Fallback used? | Time spent | Notes |
|---|---|---|---|---|---|---|
| 1 | Nested list (≥3 levels), indentation, collapsible disclosure | **Yes** | No | No | ~20 min | `List` + `List.ForEach` over a flattened pre-order row array. Indentation is `padding(leading: depth × 30)`. Disclosure is a borderless `Button` with `chevron.right` + `rotationEffect` + `animation(.snappy)`. Collapse is model state, so the rows simply leave the array; there is no per-row `.transition` (not exposed). |
| 2 | Animated completion circle; completed rows dimmed or hidden per a "Show Completed" toggle | **Yes** | No | No | ~15 min | `Image` `circle` → `largecircle.fill.circle` with `contentTransition('symbolEffect' replace)` + `animation`. With Show Completed off, a completed row stays visible for 1.5 s and then leaves, like Reminders (a model `keepVisible` set). Completing a parent cascades to its children. |
| 3 | Swipe actions: trailing delete, leading flag/complete, full swipe | **Yes** | No | No | ~5 min | `SwipeActions` with `edge` + `allowsFullSwipe`, `tint`, and destructive `role`. Worked on device the first time. "Flag" maps to iCalendar `PRIORITY:1`, because VTODO has no flag field. |
| 4 | Inline edit; Return commits + creates a sibling below with focus; empty title + Return/blur deletes | **Yes, with a JS workaround** | No | No | ~20 min build + ~45 min keyboard fix | **Biggest surprise.** The naive version (`onSubmit` → new row with `autoFocus`) drops and re-shows the keyboard on every Return and on every tap-to-switch: the old field resigns before the new one focuses, and there is no shared focus binding to hand over atomically. Fix: use an `axis="vertical"` `TextField`, intercept `"\n"` in `onTextChange` (because `onSubmit` resigns), and keep the old field mounted until the new field reports `onFocusChange(true)`, with an 800 ms fallback. Confirmed on device: no dip on Return or on tap-to-switch. |
| 5 | Indent / outdent | **Yes** (drag, menu) | No | No | ~15 min | Main path is **drag** (row 6): drop between a parent and its first child to nest; drop next to a row to become its sibling. A long-press `ContextMenu` with Indent/Outdent/Flag/Delete also works, but it is **opt-in** because it blocks drag. A keyboard-toolbar version (`ToolbarItem placement="keyboard"`) worked, but was removed at the developer's request. |
| 6 | Drag to reorder within a parent; stretch: reparent by dropping onto or between rows | **Reorder + between-row reparent: yes.** **Drop onto a row: no.** | Only for drop-onto-row nesting (optional) | No | ~20 min `onMove` + ~20 min custom module + ~15 min diagnosis | `List.ForEach onMove` gives long-press lift-and-drag **without edit mode**, but only if the row is **not** inside a `ContextMenu`. With a `ContextMenu`, long-press opens the menu and drag never starts. That cost a device round-trip to find. The flat-index → tree mapping is pure TS (`applyFlatMove`, tested) in two modes: same-parent reorder, and reparent by drop position. There is no horizontal-offset depth picking like Reminders. Drop-*onto*-a-row needs `.draggable` + `.dropDestination`, which Expo UI does not expose: built as a ~43-line custom modifier, verified only in CI (Expo Go cannot load custom modules). |
| 7 | Add-task row at the bottom | **Yes** | No | No | ~5 min | A `Button` with `Label "New Reminder"` + `plus.circle.fill` as the last list child. It appends a row in edit mode with focus. |
| 8 | Performance with 500 mock tasks | **Mostly** | No | No | ~30 min instrumentation | See section 5. Device (Expo Go, dev JS): ~56 JS fps while scrolling, dips to 48 on long scrolls, noticeable. A self-inflicted re-render bug was found and fixed afterwards; it needs a re-measure. Release simulator numbers: <!-- TODO(ci) -->. |
| 9 | Native iOS 26 look (Liquid Glass) | **Yes, for free** | No | No | ~0 min | The `NavigationStack` large title, toolbar `Menu`, bottom bar, swipe buttons and context menu are the real SwiftUI controls, so they pick up iOS 26 Liquid Glass and dark mode with no work. |

**Fallbacks to React Native core.** No `FlatList`, RN `TextInput` or gesture library was used on
iOS. Two non-UI React Native APIs were used:
- `Keyboard` listeners, which only count keyboard show/hide events for the HUD;
- `requestAnimationFrame`, for the JS-fps counter.

The Android universal screen needed one RN `View` with `flex` to bound two `Host`s (see section 3).

---

## 3. Custom native code

The module is `modules/ui-extras/`: a local Expo module, iOS only, autolinked. In total it is
**217 lines** (Swift 153, TS 39, podspec/config 25). **None of it is required for the product.**

| File | Lines | What | Needed for the product? | Android Compose counterpart |
|---|---|---|---|---|
| `ios/TaskDragDropModifiers.swift` | 43 | `taskDraggable(uid)` → `.draggable(uid)`; `taskDropTarget(uid)` → `.dropDestination(for: String.self)` with an `isTargeted` highlight, dispatching `{dragged, target}` to JS | Only for drop-*onto*-row nesting (row 6 stretch) | ~60–80 lines: `Modifier.dragAndDropSource` / `dragAndDropTarget` (Compose 1.6+) on the row, registered the same way through `@expo/ui/jetpack-compose`'s modifier extension point (not verified in this spike). Reorder itself has no stock Compose `LazyColumn` equivalent of `onMove`; it needs a reorder library or ~150–250 lines of custom long-press/offset logic. |
| `ios/UiExtrasModule.swift` | 35 | Registers both modifiers with Expo UI's `ViewModifierRegistry` in `OnCreate`; exposes the frame monitor functions | Registration only | Same shape in Kotlin, ~30 lines |
| `ios/FrameMonitor.swift` | 75 | `CADisplayLink` frame pacing: fps, hitches (> 1.5 × frame budget), worst frame | No (measurement) | `Choreographer.FrameCallback` or `JankStats`, ~60 lines |
| `index.ts` | 39 | `requireOptionalNativeModule` + `createModifierWithEventListener` wrappers; no-ops when the module is absent (Expo Go) | – | shared |
| podspec + `expo-module.config.json` | 25 | Build config; depends on `ExpoUI` | – | `build.gradle` |

**What the extension point was like.**
- Expo UI's `ViewModifierRegistry` lets a third-party module add a SwiftUI modifier that JS
  applies like a built-in one, with events coming back through the view's event dispatcher.
- It compiled and linked the first time in CI, with no changes to `@expo/ui`.
- Limitation: events are keyed by modifier type, so there is one handler per modifier type per view.
- The undocumented part was finding the registry: it is in the `@expo/ui` Swift sources, not the docs.

---

## 4. API surprises

**Docs vs. the shipped package (SDK 58).**
- The `swift-ui` docs index lists 47 components. The package ships more, undocumented in that table:
  `Chart`, `ContentUnavailableView`, `GlassEffectContainer`, `Grid`, `LabeledContent`,
  `NavigationLink`, `ShareLink`, `Stepper`, `Mask`, `SyncToggle`, `withAnimation`.
- The `ForEach` doc page is a stub. The real API is `List.ForEach`, with `onMove`/`onDelete`.
- `List.ForEach` recycling is **JS-driven**: SwiftUI's `ForEach` iterates keys while JS renders a
  pool of slot components. Rows outside the window are empty placeholders sized by
  `estimatedItemSize`. Consequences:
  - JS-thread stalls show up as blank rows while scrolling;
  - a recycled slot keeps its React state, so the inline editor must be keyed by uid.
- The universal `List.ForEach` has **no** `onMove`/`onDelete`. Only the `swift-ui` one does.
- `withAnimation` needs `react-native-worklets`, with worklet bodies.
- `TextField` `onTextChange` is async unless it is a worklet. The docs warn against writing back to
  the text in it; we write back only to strip the intercepted newline, and that works.

**Missing SwiftUI surface that a Reminders clone wants.**
- **No focus binding.** There is no `.focused($binding)`/`FocusState`, only per-field `autoFocus` and
  ref `focus()`/`blur()`. This caused the keyboard-dip problem (row 4).
- **No drag-and-drop modifiers.** `draggable`, `dropDestination`, `onDrag`/`onDrop` and
  `ForEach.onInsert` are all missing.
- **No `onKeyPress`.** Return and hardware-keyboard Tab/Shift-Tab can't be handled directly.
  Return is caught through the newline trick.
- **No `.transition`** for insert/remove, and **no `sensoryFeedback`** (haptics need `expo-haptics`).
- **Long-press conflict:** wrapping a row in `ContextMenu` silently disables `onMove` drag. Neither the
  docs nor a dev warning mention it.

**Tooling.**
- TypeScript 6 (SDK 58 template) defaults `types` to `[]`, so `@types/jest` is ignored until
  tsconfig sets `"types": ["jest", "react-native"]`.
- `npx expo install jest … -- --save-dev` put the packages in `dependencies`; they had to be moved.
- `create-expo-app` ships no lint config. The first `npx expo lint` installs `eslint-config-expo`, whose
  React-compiler rules then found a real perf bug (section 5).
- Expo Go on SDK 58 requires an Expo login on both the CLI and the phone for tunnelled projects.
  `--go` is needed once `expo-dev-client` is installed.
- `testID` maps to `accessibilityIdentifier`, so Maestro and XCUITest can target SwiftUI rows directly.
  This includes SwiftUI's propagation rule: a `testID` on a container (here `SwipeActions`) is applied
  to **every** element inside it and hides the children's own ids. Every first-run flow failed on that.
- On iOS 26 a `Text` in a `bottomBar` `ToolbarItem` is drawn as a small Liquid Glass pill and
  truncated. The full text is still in the accessibility tree, which is where the CI perf numbers come from.
- A live HUD that redraws every second makes Maestro's `waitForAnimationToEnd` wait out its full
  timeout on every call. Cap it with `timeout:`.
- Maestro's iOS `swipe` cannot long-press-then-drag, so drag gestures are driven by XCUITest
  `press(forDuration:thenDragTo:)`.

---

## 5. Performance

**Model (Node, Jest):** flattening 500 tasks takes well under 50 ms (asserted in tests). In-app
timings are shown by the on-screen HUD:
- reducer ms, flatten ms, and dispatch → commit ms;
- JS fps;
- main-thread fps and hitches from `FrameMonitor`.

**Device, Expo Go (dev-mode JS, unminified, no Hermes bytecode).**
- Scrolling 500 tasks ran at ~56 JS fps, with dips to 48 on long scrolls. The developer noticed the
  dips: "fine-ish".
- Completing, collapsing, editing and dragging all felt instant.
- Caveat: Expo Go dev mode is the worst case. These are JS-thread fps; SwiftUI scrolling itself runs
  on the main thread, but recycled rows only fill in when JS gets to them.

**Self-inflicted bug found afterwards.**
- `useCommitTimer` returned a new object every render, so the row callbacks changed every render.
  That defeated `memo` on `TaskRow`, and the HUD's once-per-second fps update re-rendered every
  visible row.
- Fixed, then re-measured: <!-- TODO: device re-measure if the developer reports back -->.
- Lesson: with JS-driven recycling, ordinary React re-render mistakes surface as scroll jank.

**Release build, iOS 26 simulator (CI):** <!-- TODO(ci): HUD numbers from 08-perf-500 screenshots/video -->.

---

## 6. Screenshots

<!-- TODO(ci): copy from CI artifacts into docs/screenshots/ and list here -->

---

## 7. Recommendation

<!-- TODO: finalize after CI perf numbers -->
