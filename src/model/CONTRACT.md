# src/model contract

Pure TypeScript, no React / React Native / @expo/ui imports. Types live in `types.ts`.
All functions are pure: they never mutate their inputs and return a new `TaskMap`
(unchanged tasks keep object identity; changed tasks are new objects).
Unknown uids are a no-op (return the same map), never a throw.

Sibling order = ascending `sortOrder`, ties broken by `uid` (string compare).

`Task` has no flag and no priority (product decision). The VTODO codec (`vtodo.ts`) never reads or
writes `PRIORITY`; a value set by another client survives every write untouched (tested).

## `tree.ts`

| Function | Semantics |
|---|---|
| `childrenOf(tasks, parentUid?)` → `Task[]` | Direct children in sibling order. `parentUid` undefined = top level. A task whose `parentUid` points to a missing task counts as top level. |
| `descendantsOf(tasks, uid)` → `string[]` | All descendant uids (depth-first, sibling order), not including `uid`. |
| `insertAfter(tasks, afterUid, init)` → `{ tasks, uid }` | Creates a new task (fields from `init: Partial<Task>`, `uid` generated if absent, `completed:false`, `title:''` defaults) as a **sibling** of `afterUid`, placed immediately after it in sibling order (so it renders below `afterUid`'s subtree). |
| `appendChild(tasks, parentUid | undefined, init)` → `{ tasks, uid }` | New task as the last child of `parentUid` (or last top-level task). Used by the "Add task" row. |
| `deleteTask(tasks, uid)` → `TaskMap` | Removes `uid` **and all its descendants**. |
| `updateTask(tasks, uid, patch)` → `TaskMap` | Shallow patch (title, notes, due…). Must not change `uid`/`parentUid`/`sortOrder` via patch (ignore those keys). |
| `setCompleted(tasks, uid, completed, nowIso)` → `TaskMap` | `true`: sets `completed` + `completedAt=nowIso` on the task **and all descendants** that are not already completed. `false`: clears `completed`/`completedAt` on the task **and all its completed ancestors** (a parent can't stay done with an open child). |
| `indent(tasks, uid)` → `TaskMap` | Task becomes the **last child of its previous sibling**. No-op if it has no previous sibling. Its own children move with it (they stay its children). |
| `outdent(tasks, uid)` → `TaskMap` | Task becomes a sibling of its current parent, placed **immediately after the parent**. No-op for top-level tasks. Its own children move with it. Later siblings stay under the old parent. |
| `moveWithinParent(tasks, uid, toIndex)` → `TaskMap` | Reorders among siblings. `toIndex` is the final index in the sibling list after the move (clamped to `[0, siblings-1]`). |
| `reparent(tasks, uid, newParentUid | undefined, index)` → `TaskMap` | Moves the task (with its subtree) to be child number `index` (clamped) of `newParentUid`. **No-op if `newParentUid` is `uid` or one of its descendants** (cycle). |

### sortOrder strategy
Integers. New positions take the midpoint between neighbours (`floor`), or `last + SORT_ORDER_STEP`
at the end, `first - SORT_ORDER_STEP` at the start. If there is no integer gap, renumber **only that
sibling list** to `SORT_ORDER_STEP, 2*STEP, …` (every renumbered task becomes a server write in the real
app, so avoid renumbering when a gap exists).

## `flatten.ts`

| Function | Semantics |
|---|---|
| `flattenVisible(tasks, { collapsed, showCompleted })` → `VisibleRow[]` | Pre-order walk in sibling order. Children of a uid in `collapsed` are omitted (the collapsed row itself is shown with `isCollapsed: true`). When `showCompleted` is false, a completed task **and its whole subtree** are omitted. `hasChildren` reflects children that would be visible under the current `showCompleted` setting (ignoring collapse). `depth` 0 = top level. |
| `applyFlatMove(tasks, rows, sourceIndex, destination, mode)` → `TaskMap` | Maps a SwiftUI `List.onMove` on the flattened rows to a tree operation. `rows` are the rows the user saw; `destination` follows SwiftUI semantics (index **before** removal, may equal `rows.length`). The moved block is the source row **plus its visible descendants** (the rows after it with greater depth). Compute `above` = last row before the drop point that is not part of the moved block, `below` = first row at/after the drop point that is not part of the moved block. **`mode: 'sameParent'`**: only reorder among the source's siblings: target index = number of source siblings (excluding source) that appear before the drop point; result via `moveWithinParent`. **`mode: 'reparent'`**: if no `above` → top level, index 0. Else if `below` exists and `below.depth > above.depth` → becomes **first child of `above`**. Else → sibling of `above`, placed immediately after `above` (parent = `above.task.parentUid`). Cycle-safe via `reparent`. A no-op drop (destination === sourceIndex or sourceIndex+1 in sameParent with no change) returns the same map. |

## `reducer.ts`

`State = { tasks: TaskMap; collapsed: ReadonlySet<string>; showCompleted: boolean; editingUid?: string }`.

`reducer(state, action)` with actions:
`toggleCollapsed {uid}`, `setShowCompleted {value}`, `setCompleted {uid, completed, nowIso}`,
`delete {uid}`, `rename {uid, title}`, `startEditing {uid}`, `stopEditing`,
`submitEdit {uid, title}` (Reminders "Return": if `title.trim()` is empty → delete the task and stop editing; else rename it, `insertAfter` a new empty sibling and set `editingUid` to the new uid),
`blurEdit {uid, title}` (empty title → delete; else rename; stop editing if `editingUid === uid`),
`addAtEnd` (append a new empty top-level task and start editing it),
`indent {uid}`, `outdent {uid}`, `flatMove {sourceIndex, destination, mode}` (uses `flattenVisible(state)` rows),
`load {tasks}`.
When a task is indented under a collapsed parent, expand that parent (remove from `collapsed`) so the task stays visible.
`initialState(tasks)` helper.

## `index.ts`
Re-exports everything.

## VTODO ownership

The codec maps uid, parentUid, title, notes, completed, completedAt, due and sortOrder
as documented in types.ts. It manages creation and modification stamps on writes.
D1 owns mapping start (DTSTART), ordered tags (CATEGORIES), url (URL), recurrence
(RRULE), createdAt (CREATED) and modifiedAt (LAST-MODIFIED). Until then parseTodo
returns empty tags and omits the other new fields. New tasks default to fresh empty tags.

Start and due use YYYY-MM-DD for all-day dates and UTC ISO instants ending in Z
for timed dates. Creation and modification use UTC ISO instants.
Structured recurrence uses positive intervals and counts, an inclusive YYYY-MM-DD
end date when specified, and RFC weekday codes. Weekdays is weekly MO through FR,
biweekly is weekly interval 2, and quarterly and half-yearly use monthly intervals
3 and 6. Preserve raw RRULE values until edited. Use the raw-only Custom variant
when structured fields cannot represent the entire rule. Preserve unrelated properties.
