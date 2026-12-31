import { appendChild, foldText, tagKey, updateTask, type Recurrence, type Task, type TaskMap } from '../../../model';
import { retargetRecurrence } from './repeatLogic';

/** What the details sheet edits. Nothing reaches the list until Done. */
export interface TaskDraft {
  readonly original: Task;
  title: string;
  notes: string;
  url: string;
  due?: string;
  recurrence?: Recurrence;
  tags: string[];
  /** Titles of subtasks added in the sheet, created under the task on Done. */
  newSubtasks: string[];
  /** The text in Add Subtask that wasn't submitted yet. Done adds it too, after `newSubtasks`. */
  typedSubtask: string;
}

export function draftFromTask(task: Task): TaskDraft {
  return {
    original: task,
    title: task.title,
    notes: task.notes ?? '',
    url: task.url ?? '',
    due: task.due,
    recurrence: task.recurrence,
    tags: task.tags,
    newSubtasks: [],
    typedSubtask: '',
  };
}

const addedSubtasks = (draft: TaskDraft) =>
  [...draft.newSubtasks, draft.typedSubtask].map((title) => title.trim()).filter(Boolean);

const sameTags = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((t, i) => t === b[i]);

/**
 * The draft differs from the task it was opened from (Cancel asks before discarding it). Compares
 * the same way `applyDraft` does, so an edit put back by hand is clean again.
 */
export function isDraftDirty(draft: TaskDraft): boolean {
  const opened = draftFromTask(draft.original);
  return draft.title !== opened.title || draft.notes !== opened.notes || draft.url !== opened.url
    || draft.due !== opened.due || draft.recurrence !== opened.recurrence
    || !sameTags(draft.tags, opened.tags) || addedSubtasks(draft).length > 0;
}

/**
 * The task map after Done: one patch for the task (so a single store transaction), plus the new
 * subtasks. Returns the same map when nothing changed.
 *  - a blank title keeps the old one;
 *  - blank notes / URL are removed;
 *  - turning Date off clears Repeat even when DTSTART survives;
 *  - toggling the time rewrites a repeat's end date in the matching form (D1 carry-over).
 */
export function applyDraft(tasks: TaskMap, uid: string, draft: TaskDraft, nowIso: string): TaskMap {
  const base = tasks[uid];
  if (!base) return tasks;
  // Explicit local changes win same-field conflicts. Everything else stays live.
  const opened = draftFromTask(draft.original);
  const patch: Partial<Task> = {};
  if (draft.title !== opened.title && draft.title.trim()) patch.title = draft.title.trim();
  if (draft.notes !== opened.notes) patch.notes = draft.notes.trim() ? draft.notes : undefined;
  if (draft.url !== opened.url) patch.url = draft.url.trim() || undefined;
  if (!sameTags(draft.tags, opened.tags)) patch.tags = draft.tags;
  if ((draft.due || !draft.recurrence) && draft.recurrence !== opened.recurrence) patch.recurrence = draft.recurrence;
  if (draft.due !== opened.due) {
    patch.due = draft.due;
    const rule = 'recurrence' in patch ? patch.recurrence : base.recurrence;
    const converted = draft.due ? retargetRecurrence(rule, base.due ?? base.start, draft.due) : undefined;
    if (converted !== rule) patch.recurrence = converted;
  }
  let next = Object.keys(patch).length ? updateTask(tasks, uid, patch, nowIso) : tasks;
  for (const title of addedSubtasks(draft)) next = appendChild(next, uid, { title }).tasks;
  return next;
}

// -- tags ---------------------------------------------------------------------------------------

/**
 * The combobox rows: tags not yet applied, recent ones first, then the most used (`tagIndex`
 * counts). Typed text (a leading `#` ignored) keeps the tags containing it, ignoring case and
 * diacritics, in the same order.
 */
export function tagOptions({
  known,
  recent,
  applied,
  typed,
  limit = 5,
}: {
  known: readonly { tag: string; count: number }[];
  recent: readonly string[];
  applied: readonly string[];
  typed: string;
  limit?: number;
}): string[] {
  const query = foldText(tagKey(typed.replace(/^[#\s]+/, '')));
  const seen = new Set(applied.map(tagKey));
  const byCount = [...known].sort((a, b) => b.count - a.count || (tagKey(a.tag) < tagKey(b.tag) ? -1 : 1));
  const options: string[] = [];
  for (const tag of [...recent, ...byCount.map((e) => e.tag)]) {
    if (options.length >= limit) break;
    const k = tagKey(tag);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    if (foldText(k).includes(query)) options.push(tag);
  }
  return options;
}
