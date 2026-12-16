import { fromDeckDate, toDeckDate } from '../../data/deck/dates';
import type { DeckLabel } from '../../data/deck/types';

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
