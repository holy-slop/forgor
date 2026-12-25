# Local-first part 3b: the conflict editor and merge rules from offline-sync — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bring the conflict editor and merge rules the owner finalized on `offline-sync` into local-first. The editor is one sheet of menu rows. Complex reminder conflicts keep both versions. An orphan becomes top-level by itself. Everything else on `offline-sync` is discarded.

**Architecture:** The model and UI files that local-first has not changed are taken from `offline-sync` as they are. Files both branches changed get `offline-sync`'s changes merged in by hand. The behaviour that `offline-sync` built into its old list controller goes into the part 3 engine (`src/data/engine/`), where every merge already goes through `planMerge` (`src/data/taskConflicts.ts`). Deck's share of the same rules (card and comment copies, #36, #48) is part 4's.

**Tech Stack:** TypeScript, Jest, `@expo/ui` SwiftUI (Form, Section, Menu, Button, Image).

**Spec:** `docs/superpowers/specs/2026-12-25-local-first-design.md` (local-first), plus the owner's conflict-editor decisions in `git show 0e3ee9c:docs/superpowers/specs/2026-12-25-conflict-menus-design.md` and decision 13 in `git show 0e3ee9c:docs/conflicts.md`. **Reference commit: `0e3ee9c` (`offline-sync`).** Read its files with `git show 0e3ee9c:<path>`. The commits that built each piece are named in each task.

## Global Constraints

- **Pull in only** the conflict editor (UI), the model's merge changes, the conflict center's kind changes and the merge strategies: decision 13, #17 automatic, and the editor rows and options. **Discard** the rest of `offline-sync`:
  - the old controllers and queues and their tests;
  - `demo/conflictSeed.ts` and the Demo menu changes;
  - scheduler changes;
  - the offline status-line removal;
  - deck controller changes.
- Decision 9 stays **withdrawn** and "Keep on This iPhone" stays (local-first rulings). Where `offline-sync`'s docs or code say otherwise, local-first wins.
- `src/model` and `src/data` have no UI or platform imports. They follow TDD: write the failing test first.
- Copy title: `copyTitle(title) = (title.trim() || 'Untitled') + ' (copy)'`. `needsCopy(conflicts)`: any `type === 'text'` conflict, or two or more conflicts. The structural `fields` conflict on a parent link (#20) is never part of a copy decision.
- Reminder notice, exactly: `"<named>" changed here and in the cloud in ways that can’t be merged. Yours is now "<copy title>".` (with a typographic apostrophe).
- Without a conflict center (`recordable` false, the Node scripts) nothing changes: the server's value wins, with the existing notice.
- **Store before send** and **exactly once**: a copy is created in the same store transaction that rewrites the original. Nothing is sent before `stored()` resolves. Merging the same row again never makes a second copy.
- UI rules:
  - No horizontal lines, and the word is "Tags".
  - Every Button in a List row is borderless, and only the menu label opens the menu.
  - Read `docs/ui-preferences.md` and `docs/expo-ui.md` first.
  - testIDs, exactly:
    - `conflict-section-<id>` (the row);
    - `conflict-option-<id>` (the menu);
    - `conflict-option-<id>-<choice>`, where choice is `mine`/`cloud` for fields;
    - `conflict-copy-<id>`;
    - `conflict-later`;
    - `conflict-done`.
- Checks for every task: `npx jest`, `npx tsc --noEmit` and `npx expo lint` all pass.
- Commits:
  - repo style, ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`;
  - explicit pathspecs;
  - never push, and never commit `.superpowers/`.
  - Never update `README.md`.

## Review Focus

1. **The app is killed between a complex merge and its send.** After relaunch exactly one copy exists and it is sent once. The next pass makes no second copy. (Task 3: `an unsent copy survives a restart and is sent once`; `merging the same row again makes no second copy`.)
2. **A complex `fields` conflict stored by part 3** (a title clash held before this change) still loads after a restart and resolves with Mine or Cloud for all its fields. (Task 1: `a held text conflict stored before copies resolves with Mine`.)
3. **A copy of a reminder with subtasks and a repeat rule.** The subtasks stay with the original. The copy has none and keeps the rule. (Task 3.)
4. **An orphan that is held, moving or refused** goes to the top level only through a path that cannot lose its hold or its move. A stored `orphan` conflict from part 3 is deleted at hydrate, and its row's hold is released. (Task 2.)
5. **A moveClash whose folded subtask has a complex clash** produces a copy or a `fields` conflict on every choice path, never a silent overwrite. (Task 4.)

---

## File map

| File | Responsibility | Task |
| --- | --- | --- |
| `src/model/merge.ts`, `textMerge.ts`, `CONTRACT.md`, tests | No text choice or hunks; `needsCopy`, `copyTitle` | 1, 3 |
| `src/data/sync/conflicts.ts` + test | `Resolution` without `{ text }`; retired kinds | 1, 2 |
| `src/features/conflicts/ConflictRow.tsx` (new), `ConflictSheet.tsx`, `draft.ts`; delete `ConflictSection.tsx`, `TextMergeRows.tsx` | The editor as menu rows | 1 |
| `src/data/taskConflicts.ts` + test, `src/data/structure.ts` | #17 automatic; `planMerge` copy | 2, 3 |
| `src/data/engine/holds.ts`, `tasks.ts`, `moves.ts`, `types.ts`; `src/data/store/types.ts`, `shapes.ts` | Engine applies #17 and copies; drops `seed` | 2, 3, 4 |
| `docs/conflicts.md`, `docs/behaviour-rules.md`, `docs/ui-preferences.md` | The rules as decided, adapted to local-first | 1, 2, 3, 4 |

Tasks run in order.

---

### Task 1: The editor as one sheet of menu rows, and no text choice

Reference commits: `51ba2b2`, `9f95b25`, `cde59fd`, `c86fad6`, `fe4f1c2`. The target files at `0e3ee9c`: `src/features/conflicts/ConflictRow.tsx`, `ConflictSheet.tsx`, `draft.ts`, `__tests__/ConflictSheet.test.tsx`, `src/model/merge.ts`, `textMerge.ts` and their tests, and `src/data/deck/__tests__/merge.test.ts`.

**Files:**
- Take from `0e3ee9c` as they are (local-first never changed them):
  - `src/model/merge.ts`, `src/model/textMerge.ts`, `src/model/__tests__/merge.test.ts`, `src/model/__tests__/textMerge.test.ts`;
  - `src/features/conflicts/draft.ts`;
  - `src/data/deck/__tests__/merge.test.ts`.
  - **Exception:** keep `needsCopy` and `copyTitle` out of `merge.ts` and its test until Task 3. Take them, then remove those two functions and their tests, so Task 3 can add them test-first.
- Create from `0e3ee9c`: `src/features/conflicts/ConflictRow.tsx`.
- Delete: `src/features/conflicts/ConflictSection.tsx`, `src/features/conflicts/TextMergeRows.tsx`, and helpers only they used.
- Merge by hand (both branches changed them):
  - `src/features/conflicts/ConflictSheet.tsx` and `__tests__/ConflictSheet.test.tsx`;
  - `src/data/sync/conflicts.ts` (`Resolution` loses `{ text }`; retired kinds wait for Task 2) and its test;
  - `src/model/CONTRACT.md` (the `joinHunks` and `FieldConflict` hunks; not `needsCopy` yet).
- Fix every other user of `joinHunks`, `hunks`, `unit` or a `{ text }` choice (`grep -rn "joinHunks\|hunks\|{ text" src`).
- Docs: `docs/behaviour-rules.md` gets "The editor gate" and "The editor's rows" from `0e3ee9c`. Adapt them: rows for list conflicts include Keep on This iPhone. Leave out "Offline is silent" (part 5). `docs/ui-preferences.md` gets the "Conflict editor" section from `0e3ee9c`.

**Interfaces:**
- `ConflictDraft` (UI): `{ choice?: string }`. `resolutionOf(conflict, draft)` maps `'mine' | 'cloud'` to `{ kind: 'fields', choices: <every field → that side> }`, and an option id to `{ kind: 'option', option }`.
- Local-first specifics the `0e3ee9c` sheet doesn't know:
  - the list owner is `{ kind: 'list', id }`, so the row's "where" is the list's name looked up by id (as local-first's `ConflictSheet` does now);
  - list conflicts carry option `device` "Keep on This iPhone", which is not destructive;
  - the destructive options are red: `accept`, `delete`, `discard`, `keepArchived`.
  - Kinds the center still records until Task 2 (`orphan`, `labelGone`) render as plain rows with their options.

- [ ] **Step 1: Write the failing tests.** Port the tests from `0e3ee9c`'s `ConflictSheet.test.tsx` onto local-first's sheet setup, and add:
  - `a list conflict row offers Keep on This iPhone first, not red`;
  - `a held text conflict stored before copies resolves with Mine` (a `fields` conflict with `type: 'text'` and stored `unit`/`hunks`, loaded through the center: Mine → `{ kind: 'fields', choices: { title: 'mine' } }`);
  - in `src/data/sync/__tests__/conflicts.test.ts`: `a stored text choice is not a valid resolution`.
- [ ] **Step 2: Run them and see them fail.** Run `npx jest src/features/conflicts src/model src/data/sync`.
- [ ] **Step 3: Implement** the files above.
- [ ] **Step 4: Run all checks.**
- [ ] **Step 5: Commit.** Subject: "Bring over the conflict editor's menu rows and drop the text choice".

### Task 2: A task under a parent the cloud deleted goes to the top level by itself (#17)

Reference commits: `d7c89bb`, `2d9d6dd`, `ac94a7d`, `a1bbb9f`. See `0e3ee9c`'s `taskConflicts.ts` (`planStructure` returns `{ topLevel, holds }`) and `sync/conflicts.ts` (`RETIRED_KINDS`). The old controller tests to port as engine tests are in `0e3ee9c:src/data/__tests__/taskListController.merge.test.ts`:
- `goes to the top level by itself, with no conflict, and is sent; its subtask follows under it`;
- `a task moved here under a deleted parent goes back to the top level by itself`;
- `sync() reads first: the orphan goes to the top level before it is sent`;
- `a task being written when the read finds its parent gone goes to the top level too`;
- `Accept Deletion of a parent edited here moves its local subtask create to the top level`.

**Files:**
- Modify:
  - `src/data/taskConflicts.ts` (`planStructure`, `ResolutionPlan`, `resolutionContext`, `planResolution`, as at `0e3ee9c`) and `src/data/__tests__/taskConflicts.test.ts`;
  - `src/data/sync/conflicts.ts` (drop `orphan` and `labelGone` from the kinds; `RETIRED_KINDS` rows are deleted at hydrate) and its test;
  - `src/data/engine/holds.ts`, `tasks.ts`, `engine.ts`;
  - `src/data/store/types.ts` and `shapes.ts` (drop `SyncMeta.seed`; a stored `seed` is ignored);
  - `src/features/conflicts/*` (remove `orphan`/`labelGone` leftovers);
  - `docs/conflicts.md` (#17 row as at `0e3ee9c`);
  - `docs/behaviour-rules.md` (the #17 sentence).
- Test: `src/data/engine/__tests__/holds.test.ts` (or a new `orphans.test.ts` in that folder).

**Interfaces:**
- The structural check in the read's transaction sets `parentUid: undefined` on each `topLevel` row. That is a sync-source write that leaves the row dirty, so it is sent. The row's own subtasks stay under it.
- A held row is skipped; it goes to the top level once its hold is released, before writes resume, as `2d9d6dd`. A row with `remote.moving`, or a refused one, is treated the same way: it changes only when the engine would send it.
- A row whose hold names a retired conflict id has its hold released. The existing orphan-hold release in `engine.ts` covers a hold whose conflict is missing.
- Remove the `orphan` resolution path (`seed`, Restore Parent) and the purged parent text in `tasks.ts`.

- [ ] **Step 1: Write the failing tests.** The five tests above, as engine tests on the harness, plus:
  - `a held orphan goes to the top level when its hold is released`;
  - `a stored orphan conflict from part 3 is deleted at hydrate and its row is released`.
- [ ] **Step 2: Run them and see them fail.** Run `npx jest src/data/engine src/data/__tests__/taskConflicts.test.ts src/data/sync`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run all checks.**
- [ ] **Step 5: Commit.** Subject: "Move a task under a parent the cloud deleted to the top level by itself".

### Task 3: Complex reminder conflicts keep both versions (decision 13)

Reference commits: `bf7ed57`, `7a8220f`, `45cac95`. See `0e3ee9c`'s `planMerge` (`MergeInput.newUid`, `MergePlan.copy`) and decision 13 "Reminders" in `0e3ee9c:docs/conflicts.md`. The old controller tests to port (from `0e3ee9c:src/data/__tests__/taskListController.merge.test.ts`):
- `the original keeps the cloud notes; mine become "(copy)" right after it`;
- `siblings without a gap are renumbered and sent, the copy still right after the original`;
- `a clashing parent: the copy goes under my parent, the original under the cloud one`;
- `a sibling a queued move takes away is not renumbered or sent` (in local-first: a sibling with `remote.moving`);
- `a held sibling is not renumbered`;
- `a copy whose parent a queued move takes away stays beside the original` (in local-first: a parent with `remote.moving`);
- `Review Focus 3: subtasks stay with the original; the copy keeps the recurrence and has no subtasks`;
- `merging the same task again after another 412 makes no second copy`;
- `Review Focus 1: an unsent copy survives a restart and is sent once`.

**Files:**
- Modify:
  - `src/model/merge.ts` (`needsCopy`, `copyTitle`), `src/model/__tests__/merge.test.ts`, `src/model/CONTRACT.md`;
  - `src/data/taskConflicts.ts` (`planMerge` copy, `MergeInput.newUid`) and its test;
  - `src/data/engine/tasks.ts`, `src/data/engine/moves.ts` (every `planMerge` call site applies `plan.copy`);
  - `docs/conflicts.md` (#3, #4, the new #51 row, decision 13 "Reminders" and "Once", adapted to local-first);
  - `docs/behaviour-rules.md` ("Complex conflicts keep both").
- Test: `src/data/engine/__tests__/copies.test.ts` (new).

**Interfaces:**
- The engine creates the copy as an ordinary new local row:
  - new local id and `uid` (from `newUid`), same `listId`, no `sync` (so it is a create), no `origin`;
  - built from the parsed fields, so unknown properties don't carry over;
  - placed per decision 13. It goes right after the original. Siblings are renumbered unless a neighbour is held, refused or has `remote.moving`; then the copy takes the original's `sortOrder` + 1. With a clashing parent it goes at the end under my parent. It never goes under a row with `remote.moving`.
- It is written in the same transaction that applies the merge to the original. The notice goes through `onNotice(listId, message)`.
- Under the list's backend the copy is sent like any create: claimed address, `uncertain`, adoption.

- [ ] **Step 1: Write the failing tests.**
  - Model:
    - `needsCopy` is true for one text conflict and for two scalars, and false for one scalar and for none;
    - `copyTitle('Weekend trip') === 'Weekend trip (copy)'` and `copyTitle('  ') === 'Untitled (copy)'`.
  - `planMerge`:
    - a notes clash with `recordable: true` returns `next: 'write'`, a `local` with the cloud's notes, and a `copy` titled `'Weekend trip (copy)'` with my notes, a new uid and the notice;
    - two scalar clashes do the same;
    - one scalar clash still holds;
    - `recordable: false` is unchanged.
  - The nine engine tests above, on the harness.
- [ ] **Step 2: Run them and see them fail.** Run `npx jest src/model src/data/__tests__/taskConflicts.test.ts src/data/engine`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run all checks.**
- [ ] **Step 5: Commit.** Subject: "Keep both versions of a reminder with a complex conflict".

### Task 4: A moveClash's folded subtasks are never overwritten (carried from part 3)

This is the first item of the spec's "Carried into later parts (from the part 3 final review)" section. `planClash` returns `along: []` under "Move to Y", and also under "Keep in X" when the home list already holds the uid. So `fieldsOf` looks only at the root, and a field changed on both sides in a folded subtask is overwritten without asking. The subtask's `folded` is never cleared either (`src/data/engine/moves.ts` `planClash`/`fieldsOf`).

**Files:**
- Modify: `src/data/engine/moves.ts`. Also fix there the two carried minors: `settle` replaces an existing `held` on a child that goes along, and `resolveMoveClash` leaves the conflicts it just recorded if the write applying the choice fails.
- Test: `src/data/engine/__tests__/moves.test.ts`.

**Interfaces:**
- Every folded row (the root and its subtasks), on every choice path, goes through the same decision as a merge:
  - a complex clash (`needsCopy`) makes a copy, as in Task 3;
  - a single scalar clash records its own `fields` conflict and holds that row;
  - a row already held on another conflict keeps that hold, and its new conflict waits until the old one is resolved.
- `folded` is cleared once applied.

- [ ] **Step 1: Write the failing tests.**
  - `Move to Y: a subtask's title changed on both sides becomes a copy, nothing overwritten`;
  - `Move to Y: a subtask's due date changed on both sides is a fields conflict on the subtask`;
  - `Keep in X with the uid already at home: a folded subtask's clash is not lost`;
  - `a subtask already held keeps its hold through a moveClash choice`;
  - `a failed write applying a moveClash choice leaves no orphan conflicts`.
- [ ] **Step 2: Run them and see them fail.** Run `npx jest src/data/engine/__tests__/moves.test.ts`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run all checks.** Strike the carried line in the spec (`docs/superpowers/specs/2026-12-25-local-first-design.md`), together with the two minors fixed here.
- [ ] **Step 5: Commit.** Subject: "Decide a moveClash's folded subtasks like any merge".
