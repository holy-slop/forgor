import type { BoardSnapshot } from '../../data/store/boardSession';
import { shiftDay, tagKey, type Card, type SmartListFilter, type TodayGroupId } from '../../model';
import { dayNoon, formatDay, relativeDayName } from '../../ui/dateFormat';

export const todayLabels: Record<TodayGroupId, string> = {
  overdue: 'Overdue',
  allDay: 'All-Day',
  morning: 'Morning',
  afternoon: 'Afternoon',
  tonight: 'Tonight',
};

export function dayLabel(day: string, today: string) {
  const name = relativeDayName(day, today);
  if (name) return name;
  const weekday = dayNoon(today).getDay();
  const thisWeek = day > today && day <= shiftDay(today, (7 - weekday) % 7);
  return formatDay(day, thisWeek ? 'weekday' : 'shortYear', 'en-US');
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

/**
 * The tag view's cards: every unarchived card that carries a label named `tag`, on each board, in
 * board and column order.
 */
export function cardsWithLabel(
  boards: readonly Pick<BoardSnapshot, 'columns' | 'labels'>[],
  tag: string,
): Card[] {
  const key = tagKey(tag);
  return boards.flatMap(({ columns, labels }) => {
    const named = new Set(labels.filter((label) => tagKey(label.title) === key).map((label) => label.id));
    if (!named.size) return [];
    return columns.flatMap((column) =>
      column.cards.filter((card) => !card.archived && card.labelIds.some((id) => named.has(id))));
  });
}
