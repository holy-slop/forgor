# src/model contract

Pure TypeScript, no React / React Native / @expo/ui imports. Types live in `types.ts`.
All functions are pure: they never mutate their inputs and return a new `TaskMap`
(unchanged tasks keep object identity; changed tasks are new objects).
Unknown uids are a no-op (return the same map), never a throw.

Sibling order = ascending `sortOrder`, ties broken by `uid` (string compare).

Malformed trees (a `RELATED-TO` cycle) are displayed by ignoring one edge per cycle while traversing;
the original `RELATED-TO` is never rewritten, so another client's data stays as it was.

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
| `setCompleted(tasks, uid, completed, nowIso)` → `TaskMap` | `true`: sets `completed` + `completedAt=nowIso` on the task **and all descendants** (see Series for recurring targets) that are not already completed. `false`: clears `completed`/`completedAt` on the task **and all its completed ancestors**. |
| `indent(tasks, uid)` → `TaskMap` | Task becomes the **last child of its previous sibling**. No-op if it has no previous sibling. Its own children move with it (they stay its children). |
| `outdent(tasks, uid)` → `TaskMap` | Task becomes a sibling of its current parent, placed **immediately after the parent**. No-op for top-level tasks. Its own children move with it. Later siblings stay under the old parent. |
| `moveWithinParent(tasks, uid, toIndex)` → `TaskMap` | Reorders among siblings. `toIndex` is the final index in the sibling list after the move (clamped to `[0, siblings-1]`). |
| `reparent(tasks, uid, newParentUid | undefined, index)` → `TaskMap` | Moves the task (with its subtree) to be child number `index` (clamped) of `newParentUid`. **No-op if `newParentUid` is `uid` or one of its descendants** (cycle). |

### sortOrder strategy
Integers. New positions take the midpoint between neighbours (`floor`), or `last + SORT_ORDER_STEP`
at the end, `first - SORT_ORDER_STEP` at the start. If there is no integer gap, renumber **only that
sibling list** to `SORT_ORDER_STEP, 2*STEP, …` (every renumbered task becomes a server write in the real
app, so avoid renumbering when a gap exists). The Nextcloud Tasks web app reorders in steps of 1, so
gaps of 1 are common in lists arranged on the web, and a Forgor reorder there often has to renumber. A task
without `X-APPLE-SORT-ORDER` reads as the seconds from 2001-01-01 to its `CREATED`.

## `flatten.ts`

| Function | Semantics |
|---|---|
| `flattenVisible(tasks, { collapsed, showCompleted })` → `VisibleRow[]` | Pre-order walk in sibling order. Children of a uid in `collapsed` are omitted (the collapsed row itself is shown with `isCollapsed: true`). When `showCompleted` is false, a completed task **and its whole subtree** are omitted. `hasChildren` reflects children that would be visible under the current `showCompleted` setting (ignoring collapse). `depth` 0 = top level. |
| `applyFlatMove(tasks, rows, sourceIndex, destination, mode)` → `TaskMap` | Maps a SwiftUI `List.onMove` on the flattened rows to a tree operation. `rows` are the rows the user saw; `destination` follows SwiftUI semantics (index **before** removal, may equal `rows.length`). The moved block is the source row **plus its visible descendants** (the rows after it with greater depth). Compute `above` = last row before the drop point that is not part of the moved block, `below` = first row at/after the drop point that is not part of the moved block. **`mode: 'sameParent'`**: only reorder among the source's siblings: target index = number of source siblings (excluding source) that appear before the drop point; result via `moveWithinParent`. **`mode: 'reparent'`**: if no `above` → top level, index 0. Else if `below` exists and `below.depth > above.depth` → becomes **first child of `above`**. Else → sibling of `above`, placed immediately after `above` (parent = `above.task.parentUid`). Cycle-safe via `reparent`. A no-op drop (destination === sourceIndex or sourceIndex+1 in sameParent with no change) returns the same map. |
| `moveTask(tasks, rows, uid, parent, before)` → `TaskMap` | A drop given by ids: moves `uid` with its whole subtree under `parent` (undefined = top level), directly above the visible row `before` (undefined = the end). `rows` say which tasks are visible and collapsed; order and nesting come from `tasks`, which a sync may have changed since. The task lands directly after the last visible child of `parent` above the place, so before hidden siblings that follow that child. Without such a child it becomes the last child of a collapsed `parent`, else the first child. Returns the **same map** when the task has that parent and next visible row already, in `tasks` or in `rows` (a drop in place never undoes a sync), and when the ids don't fit together: `uid`, `parent` or `before` is gone or not visible, `parent` or `before` is in the moved subtree, `parent` isn't above the place, the place is past the end of `parent`'s subtree, or `before` is deeper than a child of `parent`. |

## `queries.ts`, `queryDates.ts`, `search.ts` (smart lists, dates, search, tags)

Pure functions over `ListTask { listId, task }` items from many lists. No clock, no implicit zone:
`QueryContext { now, timeZone? }` (default `deviceTimeZone`; tests use `fixedOffsetTimeZone` /
`ianaTimeZone`). Input order is significant: list groups appear in order of their first task and ties
keep input order (the app passes the store's tasks as `selectListTasks` gives them), except in Today and
Scheduled, where tasks due at the same time have a fixed order of their own (below).
Every result has `count` = number of items; home tiles use `homeCounts`, which calls the same functions.
Items are `TaskItem` (`key = taskKey(listId, uid)`, UIDs are unique only per list) or, in Today and
Scheduled only, `DeckItem` (`kind: 'deck'`, the caller's `DueItem` as `card`, `key = deck:<cardId>`).

Module split: `queryDates.ts` (time zones, `localDayOf`, `shiftDay`, `taskDueInfo`, `deckDueInfo`), `queryItems.ts` (`ListTask`, `TaskItem`, `taskKey`), `search.ts` (`foldText`, `searchTasks`, `tagIndex`), `queries.ts` (list composition: `todayList`, `scheduledList`, `allList`, `completedList`, `evaluateSmartList`, `homeCounts`). All are re-exported from `src/model`.

| Function | Semantics |
|---|---|
| `taskDueInfo(due, ctx)` | All-day `YYYY-MM-DD` names a day, overdue from the next day on. Timed (ISO instant): local day and minutes in the zone, overdue once `instant <= now`. Unparseable → `undefined`. |
| `deckDueInfo(due, ctx)` | `YYYY-MM-DD` (src/data/deck's mapping of a local 23:59 due) is all-day. An instant is a timed due, except a local time of exactly 23:59 (any seconds) counts as all-day on that day (`docs/nextcloud-api.md` Part D). |
| `todayList(tasks, cards, ctx, lists = [])` | Open tasks / open cards (`done === null`) whose local day ≤ today. Groups in this order, empty ones omitted: `overdue` (earlier days), `allDay`, `morning` (< 12:00), `afternoon` (12:00–16:59), `tonight` (≥ 17:00). A timed item earlier today stays in its part of the day with `due.overdue = true`. Sorted by day, all-day before timed, then time. Due at the same time: tasks before cards; tasks by list (`lists`: the list ids in Home's order, lists it doesn't name last, as they come), then as `flattenVisible` orders the whole list (sibling order, subtasks under their parents, also when a parent is undated or completed); cards in input order (`selectDueCards`: board, column, place in the column). So only a new due, a move or a reorder moves an item, never another edit. |
| `scheduledList(tasks, cards, ctx, lists = [])` | All open dated items: one `overdue` group (days before today), then one group per day ascending (`kind` `today` / `tomorrow` / `day`, `day` = YYYY-MM-DD). Same sort. |
| `allList(tasks, showCompleted = false)` | Open tasks by list, each list as `flattenVisible(…, { showCompleted: false })` shows it (completed subtrees hidden, `depth`, `hasChildren`). Lists without open tasks are omitted. |
| `completedList(tasks, ctx, 'date' \| 'list')` | Completed tasks, newest `completedAt` first (missing last). `'date'`: one group per local completion day, newest day first, then `undated`. `'list'`: one group per list. |
| `evaluateSmartList(filter, tasks, ctx)` | `SmartListFilter` (same shape as `SmartListDefinition['filter']`). All criteria must hold; missing criteria and **empty** tag/list selections impose nothing. Tags `any`/`all`, case-insensitive. Time: `hasTime` or `noTime` (includes undated). Date: `next` (N days including today), `noDate`, `today` (local day = today), `overdue` (open and overdue), `scheduled` (has a due), `hasTime` (timed), `range` (local day within both dates, inclusive). Reminders only. Grouped by list, flat (`depth` 0). |
| `tagIndex(tasks)` | Every tag on any task, identity case-insensitive (first spelling wins), `count` = open tasks carrying it (0 if only on completed ones), sorted by `foldText`. |
| `searchTasks(tasks, query)` | Words of `foldText(query)` must all match (AND) in title, notes, URL or a tag; a word starting with `#` matches tags only. `{ open, completed }`, each in input order. Empty query → nothing. |
| `foldText(text)` | Lower case, NFD diacritics removed, plus ß→ss, æ→ae, œ→oe, ø→o, ł→l, đ/ð→d, þ→th, ı→i. |

## `reducer.ts`

`State = { tasks: TaskMap; collapsed: ReadonlySet<string>; showCompleted: boolean; editingUid?: string }`.

`reducer(state, action)` with actions:
`toggleCollapsed {uid}`, `setShowCompleted {value}`, `setCompleted {uid, completed, nowIso}`,
`delete {uid}`, `rename {uid, title}`, `startEditing {uid}`, `stopEditing`,
`submitEdit {uid, title}` (Reminders "Return": if `title.trim()` is empty → discard only a new draft, preserve an existing title and stop editing; else rename it, `insertAfter` a new empty sibling and set `editingUid` to the new uid),
`blurEdit {uid, title}` (empty title → discard only a new draft; else rename; stop editing if `editingUid === uid`),
`addAtEnd` (reuse the pending draft or append a new empty top-level task and start editing it),
`indent {uid}`, `outdent {uid}`, `flatMove {sourceIndex, destination, mode}` (uses `flattenVisible(state)` rows),
`load {tasks}`.
When a task is indented under a collapsed parent, expand that parent (remove from `collapsed`) so the task stays visible.
`initialState(tasks)` helper.

## `index.ts`
Re-exports everything.

## VTODO ownership

The codec maps uid, parentUid, title, notes, completed, completedAt, due and sortOrder
as documented in types.ts. These Nextcloud mapping rules live in the codec, not in the model:
completed means `COMPLETED` is set or `STATUS` is `COMPLETED` or `CANCELLED`; completing writes
`COMPLETED`, `PERCENT-COMPLETE:100` and `STATUS:COMPLETED`, reopening removes the first two and writes
`STATUS:NEEDS-ACTION`. The parent is the first `RELATED-TO` whose `RELTYPE` is `PARENT` or missing;
other links are kept. Only changed properties are rewritten. It manages creation and modification stamps on writes.
CREATED and LAST-MODIFIED supply read-only createdAt and modifiedAt in UTC.
Writes stamp LAST-MODIFIED and DTSTAMP. New resources also stamp CREATED.
Notes retain Markdown text and whitespace. Editing notes replaces DESCRIPTION
and drops X-ALT-DESC. Clearing url removes URL.

Tags default to a fresh empty array. Read all nonempty CATEGORIES values in wire order.
Write one comma-separated property for zero or one existing group. With several,
retain surviving tags in their original groups, append additions to the first
and remove empty groups. Clearing tags removes all groups.

### Dates

Start (DTSTART) and due (DUE) use YYYY-MM-DD or UTC ISO instants. Floating
times use device local time. Embedded time zones take precedence, with Intl
for standalone IANA names and local time for unknown names. Edited dates use
VALUE=DATE or UTC Z, except multi-select day moves with Time off. These
keep the TZID wall clock when present and the device clock otherwise,
preserving UTC, floating or TZID form. A repeated time selects its first
occurrence (RFC 5545 §3.3.5). A picker gap advances to the first valid instant. The codec leaves unchanged
TZID properties alone.
In updateTask, switching an endpoint between date and time converts its
partner using the device calendar day or local midnight.

Loading does not repair dates. Moving an endpoint past the other shifts the
other by the same delta, or sets both equal if the edited endpoint was absent.
Removing the last date clears recurrence. Adding recurrence without either
date sets start to now. updateTask accepts an optional fourth nowIso argument
for deterministic edits. Creation and direct codec edits use their supplied now.

### Series

Structured RRULEs support daily, weekly, monthly and yearly frequencies,
positive intervals, weekly weekday codes, positive COUNT or inclusive date
UNTIL. Weekdays use MO through FR, biweekly uses weekly interval 2, quarterly
and half-yearly use monthly intervals 3 and 6. Timed onDate ends use local 23:59:59 encoded in UTC.
Display UTC limits by local date and honor their exact instant. All-day ends
use DATE. On timed series a foreign DATE limit means local midnight.
Other rules stay custom. Preserve the unfolded raw value until edited: parsing drops explicit
defaults, and the form cannot represent every rule.

setCompleted(true) processes each open descendant first using the same completion
rules. A recurring child with a next occurrence advances and stays open even
when its parent closes. For an open recurring target
iterate from due or, if absent, start in local wall time. Skip the instance day.
Advance the existing endpoint(s), preserving elapsed timed spans or calendar
day spans. Decrement COUNT once. The open master carries an internal symbol
through immutable edits so the codec removes STATUS, COMPLETED and
PERCENT-COMPLETE on advancement. Manual moves retain partial progress.
Pass the reducer result directly to the codec before JSON serialization.

No date, COUNT at most one or failed or exhausted iteration means plain completion
with the dates and rule retained. This deliberately fixes the web app's
UNTIL bug where the final instance stays open. Reopening follows ordinary
ancestor rules. Never create exceptions. Preserve other clients' exceptions
and skip resources containing only exceptions. Other properties and nested
components survive ical.js reserialization, which can normalize wire formatting.

## `textMerge.ts`

`mergeText(base, mine, cloud, unit)` is a three-way merge on tokens using `node-diff3`
(`diff3Merge(mine, base, cloud, { excludeFalseConflicts: true })`). Identical changes on both
sides are not conflicts. `tokenize` splits `'words'` into runs of non-whitespace and runs of
whitespace, and `'lines'` into lines that keep their `\n` or `\r\n`, so `tokenize(x).join('') === x`.

diff3 puts changes that touch (neighbouring lines or words) into one conflict region. Inside such a
region each side's changes are diffed against the region's base tokens (`diffIndices`): when no
change of mine and no change of the cloud clash, both apply and the region is clean. Two changes
clash when they change the same base tokens, insert at the same position, or one inserts strictly
inside the tokens the other changed. So `mergeText('a\nb\nc', 'a\nB\nc', 'a\nb\nC', 'lines')` is
`'a\nB\nC'`, and an insertion next to a token the other side changed goes before (or after) it,
while the same line edited both ways or two insertions at one spot stay a conflict.
A region merged this way stays a conflict when its text, joined with the tokens next to it,
re-tokenizes to other non-whitespace tokens: a side that dropped the trailing space or line end
at an edge, next to the other side's insertion there, would glue two tokens (`mergeText('x\n',
'x', 'x\ny\n', 'lines')` would give `'xy\n'`), so it asks instead.

`hunks` alternate between `ok` (adjacent clean chunks coalesced, never empty) and `conflict`
`{ base, mine, cloud }`. A conflict where one side is empty (a deletion against an edit) is still
a conflict. `merged` is the joined text, or `undefined` when any hunk conflicts.

## `merge.ts`

Three-way merge of one task for offline sync: `mergeTask(base, mine, cloud)` → `{ value, conflicts }`.
`value` has every auto-merged field applied; a conflicted field holds mine. The result is built from
`mine`, so the internal edit symbols (`advancedTo`, `movedDue`) travel with a local change that wins.
Inputs are never mutated; absent optional fields stay absent.

Every field is three-way: a side equal to the base loses to the other side, equal sides give the
cloud's value, and differing changes follow the field's rule (`scalar3(base, mine, cloud, equal?)`).

| Field | Both changed differently |
|---|---|
| `title` | `mergeText` on words; an overlap is a `text` conflict "Title" |
| `notes` | `mergeText` on lines (missing ≡ `''`, an empty result is absent); overlap → `text` conflict "Notes" |
| `due`, `start`, `recurrence` | One unit `{ due, start, recurrence }`, `scalar` conflict "Date and Repeat". Instants compare by epoch, all-day dates by string (never equal to an instant), structured rules by frequency, interval, end and weekday set (not `raw`), custom rules by `raw`. A recurring completion is a schedule change, so both advancing alike merges and advancing against a rule or date edit conflicts |
| `completed`, `completedAt` | Cannot diverge: the side that flipped wins. Completed → the cloud's `completedAt` if the cloud is completed, else mine; open → no `completedAt`. When one side advanced an open recurring base to its next occurrence (`advance(base)`'s schedule) and the other only completed it (schedule unchanged), both completed the same occurrence: the advanced open version wins, without `completedAt` |
| `tags` | Never conflicts: `mergeTagSets` by `tagKey`. A one-sided change is taken exactly; otherwise base minus removals on either side plus additions on either side, cloud order and spelling first, local additions appended, no key twice |
| `url`, `parentUid` | `scalar` conflict "URL" / "Parent" (missing ≡ `''`) |
| `sortOrder` | Never conflicts: mine if it changed, else the cloud's |
| `createdAt`, `modifiedAt` | Always the cloud's (unknown properties survive through the codec writing onto the cloud ICS) |

`FieldConflict { field, label, type: 'scalar' | 'text', base, mine, cloud }`; `field` is
`'title' | 'notes' | 'schedule' | 'url' | 'parentUid'`, in that order. Conflicts stored by older
versions may also carry `unit` and `hunks`; they are ignored.
`applyTaskChoices(merged, conflicts, choices)` resolves by field: `'mine'` / `'cloud'` (`FieldChoice`)
takes that side's value (`schedule` sets due, start and recurrence together; an absent value removes
the field). A missing choice keeps the merged value (mine).

The field rules are shared with Deck's card merge (`data/deck/merge.ts`): `mergeTextField(field,
label, unit, base, mine, cloud, conflicts)` (a one-sided change wins, else `mergeText`, else a
`text` conflict keeping mine), `mergeScalarField(field, label, base, mine, cloud, conflicts, equal?)`
(`scalar3`, else a `scalar` conflict keeping mine) and `mergeSets(base, mine, cloud, key?)` (the set
rule of `mergeTagSets`, by any key; identity by default, e.g. tag ids). `withMine(conflict, mine)`
is the conflict with another "mine" (the item as it is now).

`needsCopy(conflicts)`: the conflict is too complex to ask about (any `text` conflict, or two or
more conflicts), so both versions are kept (docs/conflicts.md decision 13). `copyTitle(title)`
names the copy: `(title.trim() || 'Untitled') + ' (copy)'`.

`sameFields(a, b)`: equal for every field the codec writes (`completedAt` at second precision);
the sync engine uses it to match server versions and uncertain candidates, and the lists adapter
to confirm a write read back after an answer without an ETag.

## `listMerge.ts`

`mergeListFields(base, mine, cloud)` → `{ value, conflicts }` merges a list's `ListFields` three ways
(docs/conflicts.md #26, #27). `name`, `color` and `icon` follow `scalar3`; a field changed on both
sides to different values is a `scalar` conflict ("Name", "Colour", "Icon") that keeps mine. Colours
compare by `sameColor` (two empty ones are the same), and no icon equals `''`. `order` is mine
whenever mine differs from the base, else the cloud's, and never conflicts. `sameListFields(a, b)`
compares the same way, with order exactly.
