# Handoff prompt: Android (universal `@expo/ui`) work

Paste everything below the line into a new agent session whose working directory is
`/home/user/work/expo-ui-reminders-spike-android`.

---

You are continuing the **Android stretch** of a time-boxed spike. Another agent is finishing the **iOS
work on the same repository at the same time**. Your job is to improve and document the Android side
**without touching anything the iOS work uses**. The isolation rules below are hard rules. If a task
seems to need breaking one, stop, write down what you would need in `docs/ANDROID_FINDINGS.md`, and
move on.

## Context

- **The spike** asks whether Expo UI (`@expo/ui`, Expo SDK 58) can deliver an Apple Reminders–quality
  nested task list. iOS uses `@expo/ui/swift-ui`. The Android stretch runs the same screen through the
  **universal** `@expo/ui` layer (Jetpack Compose underneath) and records what breaks.
- **Read first:**
  - `docs/ANDROID_FINDINGS.md`: current results, with CI run ids and the list of gaps.
  - `src/ui/universal/UniversalTaskListScreen.tsx`: the Android screen.
  - `src/ui/TaskListScreen.android.tsx`: a one-line re-export that selects it on Android.
- **Reference only, do not edit:**
  - `src/model/`: the shared pure task-tree model and reducer, with 58 Jest tests.
  - The iOS screen (`src/ui/TaskListScreen.tsx`, `TaskRow.tsx`, `EditableTitle.tsx`). `EditableTitle.tsx`
    shows the focus hand-off trick that fixed a similar keyboard problem on iOS.
- **How Android is verified:** GitHub Actions workflow `.github/workflows/android-emulator.yml`. It runs
  `expo prebuild`, `gradlew assembleRelease`, an API 35 emulator, the Maestro flows in
  `maestro/android/`, and `adb` screenshots. It runs automatically when you push branch
  `android-universal`. There is no local Android SDK or emulator on this machine.

## Tasks, in priority order

Time-box: about 3 hours in total. Stop after about 1.5 hours on any single problem, document what
you found, and move on.

1. **Inline editing is broken on Android.**
   - **Symptom:** tapping a title mounts the `TextInput` (`autoFocus`), which blurs straight away. The
     HUD shows `startEditing` then `blurEdit`. Focus jumps to the header "Done" `Checkbox`, so the next
     Return toggles it.
   - **Same bug elsewhere:** "+ Task" adds a row whose empty editor blurs, so the row gets deleted.
   - **Evidence:** run 49561651257, flows `04-inline-edit` and `07-add-task`.
   - **Goal:** find the cause and fix it inside the universal layer if possible. Ideas:
     - a delayed `ref.focus()` after mount;
     - logging the `onFocus`/`onBlur` order;
     - `recycling` off;
     - a stable `key` and a stable `renderRow`;
     - checking whether the same `TextInput` keeps focus outside `List`.
   - **Done when** flows 04 and 07 show typing, Return creating a sibling, and an empty Return deleting.
2. **The "Done" (Show Completed) checkbox ignores taps on its label**; only the box or the keyboard
   toggles it. Fix it, or document it as a universal-layer limitation.
3. **Optional, only if time remains:** survey the platform-specific `@expo/ui/jetpack-compose` layer
   for the three interactions the universal layer lacks:
   - swipe actions;
   - a long-press menu;
   - drag-to-reorder.

   Read the type definitions under `node_modules/@expo/ui/build/jetpack-compose/` and the docs. Record
   what exists and what would need custom Kotlin. A prototype is welcome only as **new** files under
   `src/ui/compose/`, selected on Android only.
4. **Keep `docs/ANDROID_FINDINGS.md` current:** the verdict table, the gaps, and the evidence (CI run
   ids, screenshot names). This document is the deliverable; polish is secondary.

## Isolation rules (hard)

**Git and branches**
- Work **only** in `/home/user/work/expo-ui-reminders-spike-android`, on branch `android-universal`.
  Never `cd` into or edit `/home/user/work/expo-ui-reminders-spike` (the iOS checkout).
- Push **only** with `git push origin android-universal`. No force-pushes, rebases of pushed commits,
  or new branches. Do not push, merge into, or check out `main`, and do not open pull requests. The
  handoff owner merges your branch later.
- Do not merge `main` into your branch unless asked. Your branch starts out ahead of
  `origin/android-universal` with commits from the local `main`; that is expected, and your first push
  publishes them on your branch only.
- Stage files **by explicit path**. Never use `git add -A`, `git add .` or `git commit -a`.
- Never use `git stash`: the stash is shared with the iOS checkout. Do not change git config, hooks
  or `.git/info/exclude`.

**Files you may change**
- `src/ui/universal/**`
- `src/ui/TaskListScreen.android.tsx`
- new files under `src/ui/compose/**`
- `maestro/android/**`
- `scripts/ci/android/**`
- `.github/workflows/android-emulator.yml`
- `docs/ANDROID_FINDINGS.md`
- `docs/screenshots/android/**`

**Everything else is read-only.** That includes `src/model/**`, `src/ui/*.tsx`, `src/ui/perf.ts`,
`modules/**`, `maestro/flows/**`, `ci-uitests/**`, `scripts/ci/*.sh`,
`.github/workflows/ios-simulator.yml`, `SPIKE_REPORT.md`, `app.json`, `package.json`,
`package-lock.json` and `tsconfig.json`. If you need a change there, write it as a proposal in
`docs/ANDROID_FINDINGS.md` under "Requests outside the Android scope".

**Dependencies**
- Do not add, remove or upgrade packages. `npx expo install`, `npm install <pkg>` and similar are out.
- The worktree has its own `node_modules` directory: a hard-linked copy of the iOS checkout's, so never
  edit files inside it. If it breaks, run `npm ci` in the worktree (that replaces the directory and
  leaves the iOS checkout alone); nothing else.

**CI**
- In `android-emulator.yml`, keep the trigger limited to `push` on `android-universal` plus
  `workflow_dispatch`. Do not add `main`, `pull_request` or `workflow_run` triggers, and keep its
  `concurrency` group.
- Never dispatch, re-run, cancel or delete runs of the `ios-simulator` workflow. Only list and inspect
  your own runs:
  `gh run list --workflow android-emulator.yml --branch android-universal`.
- Do not change repository settings, secrets, branch protection or `gh` authentication.
- Download artifacts **only into this worktree**:
  `gh run download <id> -D artifacts/ci/android-<id>`. `artifacts/` is git-ignored.

**Local processes and accounts**
- A Metro dev server on port **8081**, with an Expo tunnel, is serving the developer's phone from the
  iOS checkout. Do not start any Expo or Metro server. That includes `expo start`, `expo run:*` and
  `expo prebuild` locally, since CI does the prebuild.
- Do not kill `node` or Metro processes, and do not bind ports 8081–8090.
- Do not run `expo login`/`logout`, `eas`, or anything that publishes.
- Do not start further agents or subagents.

**Public repository**
- No personal data, emails, tokens or machine-specific secrets in commits, logs or docs.
- End commit messages with the attribution trailer your harness specifies.

## Local checks before every push

Run these in the worktree:

```bash
npx tsc --noEmit && npx jest --ci && npx expo lint
```

All must pass. The 58 model tests must stay green; you cannot change them.

## When you finish

Reply with:
- the commits you pushed (hash and subject);
- the Android CI run ids, with their conclusions;
- a short per-task summary: fixed, documented as a limitation, or not attempted;
- any requests outside the Android scope.
