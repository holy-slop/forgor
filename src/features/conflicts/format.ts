import type { Recurrence } from '../../model';
import { formatDue } from '../../ui/dateFormat';
import { presetOf, REPEAT_PRESETS } from '../tasks/details/repeatLogic';

/** Shown for an empty value (no date, no URL, no parent, an empty text). */
export const NONE = 'None';

const empty = (value: unknown) =>
  value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);

function repeatText(recurrence: Recurrence, due: string | undefined): string {
  const preset = presetOf(recurrence, due);
  if (preset === 'custom') return 'Repeats (Custom)';
  return 'Repeats ' + (REPEAT_PRESETS.find((p) => p.preset === preset)?.label ?? '');
}

/** A task's schedule (`{ due, start, recurrence }`, merge.ts): the due date, the start and the repeat. */
function scheduleText(value: unknown, now: Date): string {
  if (typeof value !== 'object' || value === null) return NONE;
  const { due, start, recurrence } = value as { due?: string; start?: string; recurrence?: Recurrence };
  const parts = [
    due ? formatDue(due, now) : undefined,
    start ? 'Starts ' + formatDue(start, now) : undefined,
    recurrence ? repeatText(recurrence, due) : undefined,
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : NONE;
}

export interface FormatContext {
  now?: Date;
  /** A task's title by UID (a parent is stored as its UID). */
  taskTitle?: (uid: string) => string | undefined;
}

/**
 * A conflicted field's raw value as the editor shows it (the center stores raw values only):
 * dates through the app's date formatting, tags joined, a parent by its title, an empty value as
 * "None".
 */
export function formatValue(field: string, value: unknown, { now = new Date(), taskTitle }: FormatContext = {}): string {
  if (field === 'schedule') return scheduleText(value, now);
  if (empty(value)) return NONE;
  if (field === 'duedate' && typeof value === 'string') return formatDue(value, now);
  if (field === 'parentUid' && typeof value === 'string') return taskTitle?.(value) || value;
  if (Array.isArray(value)) {
    return value.map((v) => (typeof v === 'object' && v !== null && 'title' in v ? String(v.title) : String(v))).join(', ');
  }
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (field === 'color' && typeof value === 'string') return '#' + value.replace(/^#/, '').toUpperCase();
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}
