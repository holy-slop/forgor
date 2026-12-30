import { useRef, useState } from 'react';

import { tagIndex } from '../../model';
import type { Draft } from '../home/useHome';
import { filterFrom, type Filters } from './logic';
import type { SmartEditorProps } from './smartProps';

/** The choices of the three menus, besides a date range, which can only be kept. */
export const DATES = {
  any: 'Any',
  today: 'Today',
  overdue: 'Overdue',
  next: 'Next N Days',
  scheduled: 'Has Date',
  noDate: 'No Date',
};
export const TIMES = { any: 'Any', hasTime: 'Has Time', noTime: 'No Time' };
export const MODES = { any: 'Any selected', all: 'All selected' };

/** The filters of the smart list being made or changed, and saving it. */
export function useSmartEditor({ services, item, close, saved }: SmartEditorProps) {
  const { meta, account } = services;
  const lists = account.lists();
  const tasks = account.tasks();
  const filter = item?.filter;
  const date = filter?.date;
  const [opened] = useState<Filters>(() => ({
    date: date && date.kind !== 'hasTime' ? date.kind : 'any',
    range: date?.kind === 'range' ? date : undefined,
    time: filter?.time ?? (date?.kind === 'hasTime' ? 'hasTime' : 'any'),
    days: String(date?.kind === 'next' ? date.days : 7),
    tags: filter?.tags?.values ?? [],
    mode: filter?.tags?.mode ?? 'any',
    listIds: filter?.listIds ?? [],
    includeCompleted: filter?.includeCompleted ?? false,
  }));
  const [f, set] = useState(opened);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [error, setError] = useState('');
  const invalid = f.date === 'next' && !/^[1-9]\d{0,3}$/.test(f.days);
  const missing = f.listIds.filter((listId) => !lists.some((l) => l.id === listId));
  const tags = new Map([...f.tags, ...tagIndex(tasks).map((t) => t.tag)].map((t) => [t.toLowerCase(), t]));
  /** The value under which a tag or list is selected, if it is: tags whatever their case. */
  const selectedAs = (key: 'tags' | 'listIds', value: string) =>
    f[key].find((v) => key === 'tags' ? v.toLowerCase() === value.toLowerCase() : v === value);
  return {
    f, set, busy, lists, missing, selectedAs,
    tags: [...tags.values()],
    /** The Date menu's choices, with the range that was saved. */
    dates: { ...(f.range ? { range: f.range.start + ' – ' + f.range.end } : {}), ...DATES } as Partial<Record<Filters['date'], string>>,
    dirty: JSON.stringify(filterFrom(f)) !== JSON.stringify(filterFrom(opened)),
    /** The number of days isn't one. */
    invalid,
    error: invalid ? 'Enter 1 to 9999 days.' : error,
    toggle(key: 'tags' | 'listIds', value: string) {
      const selected = selectedAs(key, value);
      set({ ...f, [key]: selected ? f[key].filter((v) => v !== selected) : [...f[key], value] });
    },
    close() {
      if (!saving.current) close();
    },
    async save({ name, icon, color }: Draft) {
      if (saving.current || invalid) return;
      saving.current = true;
      setBusy(true);
      try {
        const all = await meta.getSmartLists();
        const next = {
          name,
          icon,
          color,
          id: item?.id ?? Date.now().toString(36),
          filter: filterFrom(f),
        };
        await meta.setSmartLists(item ? all.map((s) => (s.id === item.id ? next : s)) : [...all, next]);
        saved(next);
      } catch {
        setError('Could not save this Smart List. Try again.');
      } finally {
        saving.current = false;
        setBusy(false);
      }
    },
  };
}
