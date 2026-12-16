import { appendChild, foldText, updateTask, type Recurrence, type Task, type TaskMap } from '../../../model';
import { retargetRecurrence } from './repeatLogic';

/** What the details sheet edits. Nothing reaches the controller until Done. */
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
  };
}

const sameTags = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((t, i) => t === b[i]);

/**
 * The task map after Done: one patch for the task (so a single controller update), plus the new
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

const key = (tag: string) => tag.trim().toLowerCase();

/** Adds a tag unless it is blank or already there (case-insensitive). */
export function addTag(tags: readonly string[], input: string, existing = false): string[] {
  const tag = existing ? input : normalizeTag(input);
  if (!tag || tags.some((t) => key(t) === key(tag))) return [...tags];
  return [...tags, tag];
}

/** Tags of the account that are not on the task and start with the typed text, most used first. */
export function tagSuggestions(
  index: readonly { tag: string; count: number }[],
  current: readonly string[],
  typed: string,
): string[] {
  const prefix = foldText(key(typed.replace(/^[#\s]+/, '')));
  const used = new Set(current.map(key));
  return index
    .filter((e) => !used.has(key(e.tag)) && foldText(key(e.tag)).startsWith(prefix))
    .sort((a, b) => b.count - a.count || (key(a.tag) < key(b.tag) ? -1 : 1))
    .map((e) => e.tag);
}
