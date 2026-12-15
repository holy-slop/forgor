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
   workaround to stop the keyboard dropping and reappearing. Separately, an opened title put its
   cursor after the first character until a `setSelection` call on focus fixed it.
2. **Gestures conflict.** `ContextMenu` and `List` drag-to-reorder both want the long-press. You
   can't have Reminders' long-press menu *and* lift-to-drag on the same row. We kept drag.

Custom Swift was written only for **optional** extras:
- drop-onto-a-row-to-nest (`draggable`/`dropDestination` are not wrapped by Expo UI). It compiles and
  registers, but **does not work**: in the simulator test the List's own reorder drag took the gesture
  and the row landed as a sibling;
- a CADisplayLink frame monitor for measurement, which works.

The extension point (`ViewModifierRegistry`) is small and compiled the first time in CI. Making a
custom gesture modifier coexist with `List` reorder is the hard part, and it is unsolved here.

The **universal** `@expo/ui` layer cannot carry this screen to Android: no swipe actions, no context
menu, no reorder, no toolbar, no nav title. The port compiled and ran on an API 35 emulator, and the
nested list, collapse, checkboxes, indent/outdent buttons and 500-task scrolling work. Inline
editing does not: the `TextInput` in a list row loses focus the moment it mounts, which also breaks
"add task". It looks like a Material form, not like Reminders. If Android matters, plan a second screen on
`@expo/ui/jetpack-compose` that shares only `src/model/`. See `docs/ANDROID_FINDINGS.md`.
Follow-up Android work (the focus bug and a `jetpack-compose` survey) continues in parallel on the
`android-universal` branch, briefed by `docs/handoff/ANDROID_AGENT_PROMPT.md`. This report covers the
Android state as of the `main` merge.

**Performance with 500 tasks is good in a Release build.** On the iOS 26.5 simulator, loading took
85 ms, and the JS thread held 60 fps (lowest 54) through fast flings. On the developer's phone, the dev-mode
Expo Go build dipped to 48 fps. Details in section 5.

---

## 2. Interaction matrix

"As-is" means it was built from `@expo/ui/swift-ui` components and modifiers with no native code.
Times are approximate wall-clock times from the session log. They include diagnosis but not CI wait.

| # | Interaction | Works with Expo UI as-is? | Custom Swift module needed? | Fallback used? | Time spent | Notes |
|---|---|---|---|---|---|---|
| 1 | Nested list (≥3 levels), indentation, collapsible disclosure | **Yes** | No | No | ~20 min | `List` + `List.ForEach` over a flattened pre-order row array. Indentation is `padding(leading: depth × 30)`. Disclosure is a borderless `Button` with `chevron.right` + `rotationEffect` + `animation(.snappy)`. Collapse is model state, so the rows simply leave the array; there is no per-row `.transition` (not exposed). |
| 2 | Animated completion circle; completed rows dimmed or hidden per a "Show Completed" toggle | **Yes** | No | No | ~15 min | `Image` `circle` → `largecircle.fill.circle` with `contentTransition('symbolEffect' replace)` + `animation`. With Show Completed off, a completed row stays visible for 1.5 s and then leaves, like Reminders (a model `keepVisible` set). Completing a parent cascades to its children. |
| 3 | Swipe actions: trailing delete, leading flag/complete, full swipe | **Yes** | No | No | ~5 min | `SwipeActions` with `edge` + `allowsFullSwipe`, `tint`, and destructive `role`. Worked on device the first time. "Flag" maps to iCalendar `PRIORITY:1`, because VTODO has no flag field. |
| 4 | Inline edit; Return commits + creates a sibling below with focus; empty title + Return/blur deletes | **Yes, with two JS workarounds** | No | No | ~20 min build + ~45 min keyboard fix + ~30 min cursor fix | **Biggest surprise.** The naive version (`onSubmit` → new row with `autoFocus`) drops and re-shows the keyboard on every Return and on every tap-to-switch: the old field resigns before the new one focuses, and there is no shared focus binding to hand over atomically. Fix: use an `axis="vertical"` `TextField`, intercept `"\n"` in `onTextChange` (because `onSubmit` resigns), and keep the old field mounted until the new field reports `onFocusChange(true)`, with an 800 ms fallback. Confirmed on device: no dip on Return or on tap-to-switch. **Second catch, found in CI:** opening an existing title put the cursor after its *first character* (typing "X" gave "CXoffee beans"). Fix: `ref.setSelection(end, end)` on focus (`TextField` selection API, iOS 18+), now on by default and verified ("Coffee beansX"). |
| 5 | Indent / outdent | **Yes** (drag, menu) | No | No | ~15 min | Main path is **drag** (row 6): drop between a parent and its first child to nest; drop next to a row to become its sibling. A long-press `ContextMenu` with Indent/Outdent/Flag/Delete also works, but it is **opt-in** because it blocks drag. A keyboard-toolbar version (`ToolbarItem placement="keyboard"`) worked, but was removed at the developer's request. |
| 6 | Drag to reorder within a parent; stretch: reparent by dropping onto or between rows | **Reorder + between-row reparent: yes.** **Drop onto a row: no.** | Tried for drop-onto-row nesting (optional); it did not work | No | ~20 min `onMove` + ~20 min custom module + ~15 min diagnosis | `List.ForEach onMove` gives long-press lift-and-drag **without edit mode**, but only if the row is **not** inside a `ContextMenu`. With a `ContextMenu`, long-press opens the menu and drag never starts. That cost a device round-trip to find. The flat-index → tree mapping is pure TS (`applyFlatMove`, tested) in two modes: same-parent reorder, and reparent by drop position. There is no horizontal-offset depth picking like Reminders. Drop-*onto*-a-row needs `.draggable` + `.dropDestination`, which Expo UI does not expose. It was built as a ~43-line custom modifier, which Expo Go cannot load. In the simulator test the List's reorder drag took the gesture, and the row landed as a sibling, not a child: **not working**. **Verification:** same-parent reorder passed in the simulator (XCUITest). Reparent and outdent by drag were confirmed on the developer's phone. In CI, long drags to a far row only autoscrolled, and one target row sat under the bottom bar. |
| 7 | Add-task row at the bottom | **Yes** | No | No | ~5 min | A `Button` with `Label "New Reminder"` + `plus.circle.fill` as the last list child. It appends a row in edit mode with focus. Verified in the simulator (XCUITest): type, Return, then Return on the empty row drops it. |
| 8 | Performance with 500 mock tasks | **Yes** (Release); **mostly** (dev build) | No | No | ~30 min instrumentation + ~30 min CI harness | See section 5. Release simulator: load 85 ms, JS 60 fps (min 54) through fast flings, main thread 53–60 fps with a few 100–125 ms frames. Device (Expo Go, dev JS): ~56 JS fps, dips to 48 on long scrolls, noticeable. A self-inflicted re-render bug was fixed after the device test; that device test has not been repeated. |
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
| `ios/TaskDragDropModifiers.swift` | 43 | `taskDraggable(uid)` → `.draggable(uid)`; `taskDropTarget(uid)` → `.dropDestination(for: String.self)` with an `isTargeted` highlight, dispatching `{dragged, target}` to JS | Only for drop-*onto*-row nesting (row 6 stretch). **Does not work as built:** `List` reorder wins the drag | ~60–80 lines: `Modifier.dragAndDropSource` / `dragAndDropTarget` (Compose 1.6+) on the row, registered the same way through `@expo/ui/jetpack-compose`'s modifier extension point (not verified in this spike). Reorder itself has no stock Compose `LazyColumn` equivalent of `onMove`; it needs a reorder library or ~150–250 lines of custom long-press/offset logic. |
| `ios/UiExtrasModule.swift` | 35 | Registers both modifiers with Expo UI's `ViewModifierRegistry` in `OnCreate`; exposes the frame monitor functions | Registration only | Same shape in Kotlin, ~30 lines |
| `ios/FrameMonitor.swift` | 75 | `CADisplayLink` frame pacing: fps, hitches (> 1.5 × frame budget), worst frame | No (measurement) | `Choreographer.FrameCallback` or `JankStats`, ~60 lines |
| `index.ts` | 39 | `requireOptionalNativeModule` + `createModifierWithEventListener` wrappers; no-ops when the module is absent (Expo Go) | – | shared |
| podspec + `expo-module.config.json` | 25 | Build config; depends on `ExpoUI` | – | `build.gradle` |

**What the extension point was like.**
- Expo UI's `ViewModifierRegistry` lets a third-party module add a SwiftUI modifier that JS
  applies like a built-in one, with events coming back through the view's event dispatcher.
- It compiled and linked the first time in CI, with no changes to `@expo/ui`.
- Compiling was the easy part. At runtime, `.draggable` on a row inside `List.ForEach` with `onMove`
  lost to the List's own drag: the drop arrived as a reorder, so `dropDestination` never fired.
  A working version probably needs reorder turned off while nesting, or a UIKit-level drag interaction.
  That is more native work than this spike's time-box allowed.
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
- **Cursor position on `autoFocus`.** An `autoFocus` `TextField` (vertical axis, iOS 18+ selection
  path) opened on an existing title put the insertion point after the first character. Calling
  `ref.setSelection(end, end)` in `onFocusChange` fixes it. The phone test did not catch it, because
  the developer mostly typed into new, empty rows.

**Tooling.**
- TypeScript 6 (SDK 58 template) defaults `types` to `[]`, so `@types/jest` is ignored until
  tsconfig sets `"types": ["jest", "react-native"]`.
- `npx expo install jest … -- --save-dev` put the packages in `dependencies`; they had to be moved.
- `create-expo-app` ships no lint config. The first `npx expo lint` installs `eslint-config-expo`, whose
  React-compiler rules then found a real perf bug (section 5).
- Expo Go on SDK 58 requires an Expo login on both the CLI and the phone for tunnelled projects.
  `--go` is needed once `expo-dev-client` is installed.
- `testID` maps to `accessibilityIdentifier`, but not reliably enough to build tests on:
  - SwiftUI's propagation rule applies. A `testID` on a container (here `SwipeActions`) is applied
    to **every** element inside it and hides the children's own ids. Every first-run flow failed on that.
  - With that fixed, `testID` on a `Button` shows up, but `testID` on a `Text` (the row title, inside
    a tappable `VStack`) never appears in the accessibility tree. Tests now find rows by their visible
    title. A real app with duplicate titles would need another way to tell rows apart.
- On iOS 26 a `Text` in a `bottomBar` `ToolbarItem` is drawn as a small Liquid Glass pill and
  truncated. The full text is still in the accessibility tree, which is where the CI perf numbers come from.
- A live HUD that redraws every second makes Maestro's `waitForAnimationToEnd` wait out its full
  timeout on every call. Cap it with `timeout:`.
- Maestro's iOS `swipe` cannot long-press-then-drag, so drag gestures are driven by XCUITest
  `press(forDuration:thenDragTo:)`.
- Maestro's iOS driver died during fast 120 ms flings over 500 rows; the app kept running. The
  500-task measurement moved to XCUITest (`swipeUp(velocity: .fast)`), which was stable.
- Simulator UI tests need care around Liquid Glass chrome. Rows under the translucent bottom bar
  are "not hittable", and a tap during scroll momentum only stops the scroll.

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
- Fixed. The device test has not been repeated since; the Release numbers below include the fix.
- Lesson: with JS-driven recycling, ordinary React re-render mistakes surface as scroll jank.

**Release build, iOS 26.5 simulator (CI `macos-26`, iPhone 17 Pro), with the fix.**

The numbers come from the HUD's accessibility text. Main-thread values are `FrameMonitor` windows of
the last 2 s; a hitch is a frame longer than 1.5 × the frame budget.

| Scenario | Model work | JS thread | Main thread (2 s window) |
|---|---|---|---|
| Load 500 tasks (385 visible rows after collapsed groups) | reducer 0.1 ms, flatten 3.1 ms, dispatch→commit 85 ms | 60 fps (lowest 1 s window since launch: 54) | 60 fps, 0 hitches |
| 12 fast flings down, read after each 3 | – | 60 fps | 0–60 fps; 0–4 hitches; worst frame 108–125 ms |
| 8 fast flings back up, read after each 4 | – | 60 fps | 56–60 fps; 0–3 hitches; worst 121 ms |
| Sample list (11 rows): collapse, complete, delete, indent, reorder | reducer and flatten ≤ 0.1 ms; commit 3–37 ms | 60 fps (min 14 once, while the keyboard first appeared) | 47–55 fps; worst frames 115–245 ms |

How to read this:
- **The JS thread is not the bottleneck in Release.** It stayed at 60 fps while 500 rows were
  flung. The scrolled screenshot shows filled rows, not blank recycled placeholders.
- **The main-thread hitches are not clean measurements.** XCUITest and Maestro read the
  accessibility tree on the app's main thread, and the runner is a shared VM with a software
  renderer. Expect them to be lower on a device. One window read 0 fps, which means no frames were
  drawn in it; the cause is unknown.
- **What would settle it:** a Release build on a real iPhone, read with Instruments.
- **Keyboard:** in the inline-edit flow, the keyboard showed 8 times and hid once. The one hide was
  the final empty Return that ends editing, so the hand-off also holds in Release.

---

## 6. Screenshots

All iOS shots are from the Release build on the iOS 26.5 simulator, downscaled to 540 px wide, in
`docs/screenshots/ios/`. Android shots are in `docs/screenshots/android/` (see `docs/ANDROID_FINDINGS.md`).

| File | Shows |
|---|---|
| `01a-nested-expanded.png` | Four levels, indentation, disclosure chevrons, flag, due dates, Liquid Glass toolbar button |
| `01b-hotel-collapsed.png` | "Book hotel" collapsed (chevron rotated), its subtree gone |
| `02a-completed-lingers.png` | "Call the dentist" just completed: filled circle, lingers before hiding |
| `02d-show-completed.png` | Show Completed on: "Bread" dimmed with a filled circle |
| `04c-return-new-sibling-focused.png` | Return created an empty sibling with the cursor in it, keyboard still up |
| `04e-empty-return-deleted.png` | Return on the empty row dropped it ("Oat milk" kept) |
| `04g-cursor-without-fix.png` / `04h-cursor-with-fix.png` | Typing "X" right after opening a title: lands after "C" without the fix, at the end with it |
| `05a-context-menu-opt-in.png` | The opt-in row context menu (Indent / Outdent / Flag / Delete) |
| `06d-before-drag.png` / `06e-after-drag-reorder.png` | Long-press drag without edit mode: "Coffee beans" moved above "Milk" |
| `07e-added-from-bottom-row.png` | "New Reminder" row: task added, empty follow-up row dropped |
| `08a-500-tasks-loaded.png` / `08h-500-tasks-after-flings.png` | 500 generated tasks (385 rows); after 12 fast flings, rows are filled |
| `09-look-dark.png` | Dark appearance, no extra work |
| `10b-custom-drop-lands-as-sibling.png` | The custom drop-onto-row attempt: "Pack bags" landed as a sibling after "Call the dentist", not as its subtask |

Not shown: swipe actions. The simulator flows could not capture them, because the rows sit under the
bottom bar and the first-keyboard tip covers them. The developer confirmed them on device.

---

## 7. Recommendation

**Build the Nextcloud Tasks + Deck client in Expo, with `@expo/ui/swift-ui` for the iOS screens**,
if Android is on the roadmap or the team would rather write the sync layer (CalDAV/iCalendar,
Deck REST, offline store) once in TypeScript.

- **What it costs on the screen that matters most.** The Reminders list uses the real SwiftUI controls,
  so it looks native for free and works on a real iPhone. 500 tasks scroll smoothly in a Release
  build. The cost is a few known workarounds, not a native rewrite.
- **When to pick native SwiftUI instead.** If the app will stay iOS-only, native SwiftUI is the safer
  choice, because it removes every catch in this report. Expo UI is a thin layer over the same views, so
  there is no visual gain to win back; the gains are shared code and over-the-air updates.

**Conditions, if you go with Expo:**

1. **Settle the long-press trade-off in the design.** Long-press means drag. Row actions live in swipe
   actions and a toolbar or edit-mode menu, not in a long-press menu. Having both on one row, as
   Reminders does, would need custom native gesture work, which this spike did not attempt.
2. **Plan for a small Swift module from day one, and plan time for gestures.** Expect to write
   `ViewModifierRegistry` modifiers for SwiftUI surface Expo UI does not wrap, such as a focus
   binding or drag and drop. They are small (40–80 lines here), and the extension point needed no
   changes to `@expo/ui`. But the drop-onto-row modifier compiled and still lost its gesture to `List`
   reorder. Gesture interplay inside `List` is where native time goes. A focus modifier would be the
   first thing to try in place of the JS keyboard hand-off.
3. **Treat the JS thread as part of scroll performance.** Rows are recycled by JS, so re-render
   mistakes show up as scroll jank. Keep rows memoised with stable callbacks, keep the flattened tree
   in a memo, and check 500+ items on a Release build on a device before each release.
4. **Budget Android as its own screen.** The universal layer is not enough for this list, and its inline
   editing is broken in this SDK. Write a `@expo/ui/jetpack-compose` screen that shares `src/model/`
   and the sync code. Expect the reorder gesture there to need custom or library code.
5. **Use stable ids in tests.** `testID` is not reliable on SwiftUI `Text`; put ids on buttons, or use
   accessibility labels, and keep titles out of test selectors once real data is used.

**Next steps if the answer is go:**
- one device Release build (TestFlight) to confirm the 500-task numbers with Instruments, and to
  re-check swipe and drag-to-reparent on the Release build;
- a focus-binding modifier, to replace the keyboard hand-off;
- wire one Nextcloud account end to end (VTODO `RELATED-TO` and `X-APPLE-SORT-ORDER` round trip).
