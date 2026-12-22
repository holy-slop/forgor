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
 * The draft differs from the task it was opened from (Cancel asks before discarding it). Compares
 * the same way `applyDraft` does, so an edit put back by hand is clean again.
 */
export function isDraftDirty(draft: TaskDraft): boolean {
  const opened = draftFromTask(draft.original);
  return draft.title !== opened.title || draft.notes !== opened.notes || draft.url !== opened.url
    || draft.due !== opened.due || draft.recurrence !== opened.recurrence
    || !sameTags(draft.tags, opened.tags) || draft.newSubtasks.some((title) => title.trim() !== '');
}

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

/** Whether `tags` holds `tag`, ignoring case and surrounding spaces. */
export function hasTag(tags: readonly string[], tag: string): boolean {
  return tags.some((t) => key(t) === key(tag));
}

/**
 * Adds a tag unless it is blank or already there. A typed name is normalised and matched ignoring
 * case. An `existing` spelling (picked from a list) is matched exactly, so names that differ only
 * in case stay distinct (Deck allows such labels). The combobox never picks a case variant of an
 * applied task tag: its options leave applied ones out and `findTag` finds the applied one first.
 */
export function addTag(tags: readonly string[], input: string, existing = false): string[] {
  const tag = existing ? input : normalizeTag(input);
  if (!tag || (existing ? tags.includes(tag) : hasTag(tags, tag))) return [...tags];
  return [...tags, tag];
}

/**
 * The tag a typed name means, in its existing spelling: the same `trim().toLowerCase()` first,
 * else the same once case and diacritics are folded. A leading `#` is ignored, and the
 * `normalizeTag` form (`home office` → `home-office`) matches too.
 */
export function findTag(tags: readonly string[], typed: string): string | undefined {
  const names = [typed.replace(/^[#\s]+/, ''), normalizeTag(typed)].map(key).filter(Boolean);
  if (!names.length) return undefined;
  const folded = names.map(foldText);
  return tags.find((t) => names.includes(key(t))) ?? tags.find((t) => folded.includes(foldText(key(t))));
}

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
  const query = foldText(key(typed.replace(/^[#\s]+/, '')));
  const seen = new Set(applied.map(key));
  const byCount = [...known].sort((a, b) => b.count - a.count || (key(a.tag) < key(b.tag) ? -1 : 1));
  const options: string[] = [];
  for (const tag of [...recent, ...byCount.map((e) => e.tag)]) {
    if (options.length >= limit) break;
    const k = key(tag);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    if (foldText(k).includes(query)) options.push(tag);
  }
  return options;
}
