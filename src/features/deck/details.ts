import type { DeckBoardController } from '../../data/deck';
import { fromDeckDate, toDeckDate } from '../../data/deck/dates';
import type { DeckLabel } from '../../data/deck/types';
import { replaceText } from './nativeText';

export function commentAge(created: string, now: number) {
  const seconds = (now - Date.parse(created)) / 1000;
  if (!Number.isFinite(seconds)) return '';
  for (const [unit, size] of [['day', 86400], ['hour', 3600], ['minute', 60]] as const) {
    const count = Math.floor(seconds / size);
    if (count > 0) return `${count} ${unit}${count === 1 ? '' : 's'} ago`;
  }
  return 'Just now';
}

export function labelChoices(board: DeckLabel[], assigned: DeckLabel[]) {
  const selected = new Set(assigned.map(l => l.id));
  return board.map(label => ({ label, selected: selected.has(label.id) }));
}

export function changeDue(due: string | null, part: 'date' | 'time', value?: Date) {
  if (part === 'date' && !value) return null;
  const previous = due ? new Date(toDeckDate(due)) : undefined;
  const day = part === 'date' ? value : previous;
  if (!day) return null;
  const time = part === 'time' ? value : previous;
  const local = new Date(day.getFullYear(), day.getMonth(), day.getDate(),
    time?.getHours() ?? 23, time?.getMinutes() ?? 59);
  return fromDeckDate(local.toISOString());
}

/**
 * A card's due is already in the task model's shape (`fromDeckDate`: "YYYY-MM-DD" for local 23:59,
 * else a UTC instant), which is what `DueDatePicker` takes. The adapters only map null to undefined
 * and pass the string through untouched, so an unchanged due is byte-identical and never written.
 */
export function cardDueToPicker(duedate: string | null): string | undefined {
  return duedate || undefined;
}

export function pickerToCardDue(value: string | undefined): string | null {
  return value || null;
}

/** Keep a JS mirror for unmount, when native text is no longer available. */
export function titleSession(controller: Pick<DeckBoardController, 'recoverTitle' | 'updateCard'> & {
  card: (id: number) => { title: string } | undefined;
}, id: number) {
  let draft: string | undefined;
  function save() {
    const raw = draft;
    draft = undefined;
    const current = controller.card(id);
    if (raw === undefined || raw === current?.title) return;
    const value = raw.trim();
    if (value && !current) controller.recoverTitle(value);
    else if (value && value !== current?.title) controller.updateCard(id, { title: value });
  }
  return {
    save,
    change(value: string) { draft = value; },
    sync(field: { value: string }, title?: string) {
      if (title !== undefined && draft === undefined) replaceText(field, title);
    },
    finish(field: { value: string }) {
      if (!controller.card(id)) return;
      draft = field.value;
      save();
      replaceText(field, controller.card(id)?.title ?? '');
    },
  };
}
