import { appendChild, foldText, updateTask, type Recurrence, type Task, type TaskMap } from '../../../model';
import { retargetRecurrence } from './repeatLogic';

/** What the details sheet edits. Nothing reaches the controller until Done. */
export interface TaskDraft {
  title: string;
  notes: string;
  url: string;
  due?: string;
  recurrence?: Recurrence;
  tags: string[];
  /** Titles of subtasks added in the sheet, created under the task on Done. */
  newSubtasks: string[];
}

export function draftFromTask(task: Task): TaskDraft {
  return {
    title: task.title,
    notes: task.notes ?? '',
    url: task.url ?? '',
    due: task.due,
    recurrence: task.recurrence,
    tags: task.tags,
    newSubtasks: [],
  };
}

const sameTags = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((t, i) => t === b[i]);

/**
 * The task map after Done: one patch for the task (so a single controller update), plus the new
 * subtasks. Returns the same map when nothing changed.
 *  - a blank title keeps the old one;
 *  - blank notes / URL are removed;
 *  - without a date there is no repeat (clearing the date clears the time and the repeat);
 *  - toggling the time rewrites a repeat's end date in the matching form (D1 carry-over).
 */
export function applyDraft(tasks: TaskMap, uid: string, draft: TaskDraft, nowIso: string): TaskMap {
  const base = tasks[uid];
  if (!base) return tasks;
  const title = draft.title.trim() || base.title;
  const notes = draft.notes.trim() ? draft.notes : undefined;
  const url = draft.url.trim() || undefined;
  const due = draft.due;
  const recurrence = due ? retargetRecurrence(draft.recurrence, base.due, due) : undefined;

  const changed =
    title !== base.title || notes !== base.notes || url !== base.url || due !== base.due ||
    recurrence !== base.recurrence || !sameTags(draft.tags, base.tags);
  let next = changed ? updateTask(tasks, uid, { title, notes, url, due, recurrence, tags: draft.tags }, nowIso) : tasks;
  for (const sub of draft.newSubtasks) {
    const subTitle = sub.trim();
    if (subTitle) next = appendChild(next, uid, { title: subTitle }).tasks;
  }
  return next;
}

// -- tags ---------------------------------------------------------------------------------------

/** `#Home Office,` becomes `Home-Office`: no '#', no commas (CATEGORIES separator), no spaces. */
export function normalizeTag(input: string): string {
  return input.replace(/^[#\s]+/, '').replace(/,/g, '').trim().replace(/\s+/g, '-');
}

const key = (tag: string) => foldText(tag).toLowerCase();

/** Adds a tag unless it is blank or already there (case-insensitive). */
export function addTag(tags: readonly string[], input: string): string[] {
  const tag = normalizeTag(input);
  if (!tag || tags.some((t) => key(t) === key(tag))) return [...tags];
  return [...tags, tag];
}

/** Tags of the account that are not on the task and start with the typed text, most used first. */
export function tagSuggestions(
  index: readonly { tag: string; count: number }[],
  current: readonly string[],
  typed: string,
): string[] {
  const prefix = key(normalizeTag(typed));
  const used = new Set(current.map(key));
  return index
    .filter((e) => !used.has(key(e.tag)) && key(e.tag).startsWith(prefix))
    .sort((a, b) => b.count - a.count || (key(a.tag) < key(b.tag) ? -1 : 1))
    .map((e) => e.tag);
}
