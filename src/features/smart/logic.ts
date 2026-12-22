import type { DeckBoard, DeckCard, DeckStack } from '../../data/deck';
import { shiftDay, type SmartListFilter, type TodayGroupId } from '../../model';

export const todayLabels: Record<TodayGroupId, string> = {
  overdue: 'Overdue',
  allDay: 'All-Day',
  morning: 'Morning',
  afternoon: 'Afternoon',
  tonight: 'Tonight',
};

export function dayLabel(day: string, today: string) {
  if (day === today) return 'Today';
  if (day === shiftDay(today, 1)) return 'Tomorrow';
  const weekday = new Date(today + 'T12:00:00').getDay();
  const thisWeek = day > today && day <= shiftDay(today, (7 - weekday) % 7);
  return new Date(day + 'T12:00:00').toLocaleDateString(
    'en-US',
    thisWeek ? { weekday: 'long' } : { month: 'short', day: 'numeric', year: 'numeric' },
  );
}

export function defaultList(lists: readonly { url: string; readOnly: boolean }[]) {
  return lists.find((l) => !l.readOnly)?.url;
}

export type Filters = {
  date: 'any' | 'today' | 'overdue' | 'next' | 'scheduled' | 'noDate' | 'range';
  range?: Extract<SmartListFilter['date'], { kind: 'range' }>;
  days: string;
  time: 'any' | 'hasTime' | 'noTime';
  tags: readonly string[];
  mode: 'any' | 'all';
  listUrls: readonly string[];
  includeCompleted: boolean;
};
export function filterFrom(f: Filters): SmartListFilter {
  return {
    includeCompleted: f.includeCompleted,
    tags: f.tags.length ? { mode: f.mode, values: [...f.tags] } : undefined,
    listUrls: f.listUrls.length ? [...f.listUrls] : undefined,
    date:
      f.date === 'range'
        ? f.range
        : f.date === 'any'
          ? undefined
          : f.date === 'next'
            ? { kind: 'next', days: Number(f.days) }
            : { kind: f.date },
    time: f.time === 'any' ? undefined : f.time,
  };
}

/** Tag views match Deck labels by name: trimmed, case-insensitive. */
const labelKey = (title: string) => title.trim().toLowerCase();

/**
 * The tag view's cards: every unarchived card that carries a label named `tag`, on each loaded
 * board, in board and column order.
 */
export function cardsWithLabel(
  boards: readonly { board: DeckBoard; stacks: readonly DeckStack[] }[],
  tag: string,
): (DeckCard & { boardId: number })[] {
  const key = labelKey(tag);
  return boards.flatMap(({ board, stacks }) =>
    stacks.flatMap((stack) =>
      stack.cards
        .filter((card) => !card.archived && card.labels.some((label) => labelKey(label.title) === key))
        .map((card) => ({ ...card, boardId: board.id })),
    ),
  );
}
