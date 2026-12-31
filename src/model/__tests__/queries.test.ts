import {
  allList,
  completedList,
  evaluateSmartList,
  homeCounts,
  scheduledList,
  todayList,
  type DeckDue,
  type SmartItem,
  type SmartListFilter,
} from '../queries';
import { fixedOffsetTimeZone, ianaTimeZone, type QueryContext } from '../queryDates';
import { taskKey, type ListTask } from '../queryItems';
import type { Task } from '../types';
import { mk } from './helpers';

const L1 = 'https://cloud.test/remote.php/dav/calendars/u/home/';
const L2 = 'https://cloud.test/remote.php/dav/calendars/u/work/';

/** 2026-12-15 11:30 local time in a UTC+1 zone (CET, no DST in December). */
const CTX: QueryContext = { now: new Date('2026-12-15T10:30:00Z'), timeZone: fixedOffsetTimeZone(60) };

const at = (listId: string, task: Task): ListTask => ({ listId, task });

/** Item label for compact assertions: task title, or "deck:<cardId>". */
const label = (item: SmartItem<DeckDue>) => (item.kind === 'task' ? item.task.title : `deck:${item.card.cardId}`);

const deck = (id: number, due: string, done: string | null = null): DeckDue => ({
  cardId: String(id),
  title: `Card ${id}`,
  due,
  done,
});

describe('Today', () => {
  const tasks = [
    at(L1, mk('a', { title: 'yesterday all-day', due: '2026-12-14' })),
    at(L1, mk('b', { title: 'today all-day', due: '2026-12-15' })),
    at(L1, mk('c', { title: '08:00', due: '2026-12-15T07:00:00Z' })),
    at(L2, mk('d', { title: '12:00', due: '2026-12-15T11:00:00Z' })),
    at(L2, mk('e', { title: '17:00', due: '2026-12-15T16:00:00Z' })),
    at(L2, mk('f', { title: 'tomorrow 00:30', due: '2026-12-15T23:30:00Z' })),
    at(L1, mk('g', { title: '00:30', due: '2026-12-14T23:30:00Z' })), // yesterday in UTC, today locally
    at(L1, mk('h', { title: 'done today', due: '2026-12-15', completed: true })),
    at(L1, mk('i', { title: 'no date' })),
    at(L2, mk('j', { title: 'last week 16:59', due: '2026-12-08T15:59:00Z' })),
  ];
  const cards = [
    deck(7, '2026-12-15T22:59:00+00:00'), // local 23:59: all-day today
    deck(8, '2026-12-15T13:00:00+00:00'), // 14:00
    deck(9, '2026-12-15T09:00:00+00:00', '2026-12-15T09:30:00+00:00'), // done
    deck(10, '2026-12-20T09:00:00+00:00'),
    deck(11, '2026-12-01T09:00:00+00:00'), // overdue
    deck(12, '2026-12-15'), // date-only, as src/data/deck maps a local 23:59 due
  ];

  it('groups open tasks due today or overdue like Reminders, with Deck cards merged in', () => {
    const today = todayList(tasks, cards, CTX);
    expect(today.groups.map((g) => [g.id, g.items.map(label)])).toEqual([
      ['overdue', ['deck:11', 'last week 16:59', 'yesterday all-day']],
      ['allDay', ['today all-day', 'deck:7', 'deck:12']],
      ['morning', ['00:30', '08:00']],
      ['afternoon', ['12:00', 'deck:8']],
      ['tonight', ['17:00']],
    ]);
    expect(today.count).toBe(11);
  });

  it('marks Deck items and keeps the owning list on task items', () => {
    const items = todayList(tasks, cards, CTX).groups.flatMap((g) => g.items);
    const card = items.find((i) => i.kind === 'deck' && i.card.cardId === '7');
    expect(card).toMatchObject({ kind: 'deck', key: 'deck:7', due: { allDay: true, day: '2026-12-15' } });
    const task = items.find((i) => i.kind === 'task' && i.task.uid === 'd');
    expect(task).toMatchObject({ kind: 'task', listId: L2, key: taskKey(L2, 'd'), depth: 0 });
  });

  it('flags timed tasks earlier today as overdue but keeps them in their part of the day', () => {
    const morning = todayList(tasks, [], CTX).groups.find((g) => g.id === 'morning')!;
    expect(morning.items.map((i) => i.due?.overdue)).toEqual([true, true]);
  });

  it('omits empty groups and works without Deck items', () => {
    const today = todayList([at(L1, mk('x', { due: '2026-12-15' }))], [], CTX);
    expect(today.groups.map((g) => g.id)).toEqual(['allDay']);
    expect(today.count).toBe(1);
  });

  it('uses the injected time zone (DST in Los Angeles)', () => {
    const la: QueryContext = { now: new Date('2026-03-08T18:00:00Z'), timeZone: ianaTimeZone('America/Los_Angeles') };
    const result = todayList(
      [
        at(L1, mk('late', { due: '2026-03-09T06:30:00Z' })), // 23:30 PDT on the 8th
        at(L1, mk('next', { due: '2026-03-09T07:30:00Z' })), // 00:30 PDT on the 9th
      ],
      [],
      la
    );
    expect(result.groups.map((g) => [g.id, g.items.map(label)])).toEqual([['tonight', ['late']]]);
  });
});

describe('items due at the same time', () => {
  const due = '2026-12-15';
  const parent = mk('p', { title: 'parent', sortOrder: 2 }); // undated: only its place counts
  const tasks = [
    at(L1, mk('z', { title: 'home last', due, sortOrder: 3 })),
    at(L1, mk('s2', { title: 'second subtask', due, sortOrder: 9, parentUid: 'p' })),
    at(L2, mk('w', { title: 'work', due, sortOrder: 1 })),
    at(L1, mk('s1', { title: 'first subtask', due, sortOrder: 5, parentUid: 'p' })),
    at(L1, parent),
    at(L1, mk('a', { title: 'home first', due, sortOrder: 1 })),
    at(L2, mk('t', { title: 'work at noon', due: '2026-12-15T11:00:00Z' })),
    at(L1, mk('n', { title: 'home at noon', due: '2026-12-15T11:00:00Z' })),
    at(L1, mk('e', { title: 'home yesterday', due: '2026-12-14', sortOrder: 99 })),
  ];
  const cards = [deck(2, due), deck(1, due)];
  const home = ['home first', 'first subtask', 'second subtask', 'home last'];

  it.each([['Today', todayList], ['Scheduled', scheduledList]] as const)(
    '%s: by list, then as in the list, subtasks too, then cards as given; an earlier time still comes first', (_name, query) => {
      const shown = (order: readonly ListTask[], lists?: string[]) =>
        query(order, cards, CTX, lists).groups.flatMap((g) => g.items.map(label));
      const expected = ['home yesterday', 'work', ...home, 'deck:2', 'deck:1', 'work at noon', 'home at noon'];
      expect(shown(tasks, [L2, L1])).toEqual(expected);
      expect(shown([...tasks].reverse(), [L2, L1])).toEqual(expected); // the store's order says nothing
      // Without the lists' order: as they come. A list it doesn't name comes last.
      expect(shown(tasks).slice(0, 6)).toEqual(['home yesterday', ...home, 'work']);
      expect(shown(tasks, [L2]).slice(0, 6)).toEqual(['home yesterday', 'work', ...home]);
    });
});

describe('Scheduled', () => {
  it('groups open dated items by day: overdue first, then today, tomorrow and later dates', () => {
    const tasks = [
      at(L1, mk('a', { title: 'old', due: '2026-12-10' })),
      at(L1, mk('b', { title: 'today 15:00', due: '2026-12-15T14:00:00Z' })),
      at(L1, mk('c', { title: 'today', due: '2026-12-15' })),
      at(L2, mk('d', { title: 'tomorrow', due: '2026-12-16' })),
      at(L2, mk('e', { title: 'new year', due: '2027-01-01T08:00:00Z' })),
      at(L2, mk('f', { title: 'done', due: '2026-12-16', completed: true })),
      at(L2, mk('g', { title: 'undated' })),
      at(L1, mk('h', { title: 'earlier today', due: '2026-12-15T06:00:00Z' })),
      at(L1, mk('i', { title: 'old timed', due: '2026-12-09T12:00:00Z' })),
    ];
    const cards = [deck(1, '2026-12-16T22:59:00+00:00'), deck(2, '2026-12-14T08:00:00+00:00')];
    const result = scheduledList(tasks, cards, CTX);
    expect(result.groups.map((g) => [g.id, g.kind, g.day, g.items.map(label)])).toEqual([
      ['overdue', 'overdue', undefined, ['old timed', 'old', 'deck:2']],
      ['2026-12-15', 'today', '2026-12-15', ['today', 'earlier today', 'today 15:00']],
      ['2026-12-16', 'tomorrow', '2026-12-16', ['tomorrow', 'deck:1']],
      ['2027-01-01', 'day', '2027-01-01', ['new year']],
    ]);
    expect(result.count).toBe(9);
  });
});

describe('All', () => {
  it('groups open tasks by list in input order, subtasks under their parent', () => {
    const tasks = [
      at(L1, mk('p', { title: 'Parent', sortOrder: 1 })),
      at(L1, mk('c2', { title: 'Done child', parentUid: 'p', sortOrder: 2, completed: true })),
      at(L1, mk('c1', { title: 'Child', parentUid: 'p', sortOrder: 1 })),
      at(L1, mk('x', { title: 'Done parent', sortOrder: 2, completed: true })),
      at(L1, mk('y', { title: 'Open child of done parent', parentUid: 'x', sortOrder: 1 })),
      at(L2, mk('z', { title: 'Work' })),
    ];
    const result = allList(tasks);
    expect(
      result.groups.map((g) => [g.listId, g.items.map((i) => `${'  '.repeat(i.depth)}${i.task.title}`)])
    ).toEqual([
      [L1, ['Parent', '  Child']],
      [L2, ['Work']],
    ]);
    expect(result.groups[0].items[0]).toMatchObject({ hasChildren: true, key: taskKey(L1, 'p') });
    expect(result.count).toBe(3);
  });

  it('keeps tasks with the same uid in different lists apart', () => {
    const result = allList([at(L1, mk('same', { title: 'one' })), at(L2, mk('same', { title: 'two' }))]);
    expect(result.groups.map((g) => g.items.map((i) => i.task.title))).toEqual([['one'], ['two']]);
  });
});

describe('Completed', () => {
  const tasks = [
    at(L1, mk('p', { title: 'p', completed: true, completedAt: '2026-12-15T09:00:00Z' })),
    at(L2, mk('q', { title: 'q', completed: true, completedAt: '2026-12-14T23:30:00Z' })), // local 15th
    at(L1, mk('r', { title: 'r', completed: true, completedAt: '2026-12-13T12:00:00Z' })),
    at(L2, mk('s', { title: 's', completed: true })),
    at(L1, mk('open', { title: 'open' })),
  ];

  it('groups by local completion day, newest first; undated last', () => {
    const result = completedList(tasks, CTX, 'date');
    expect(result.groups.map((g) => [g.id, g.day, g.items.map(label)])).toEqual([
      ['2026-12-15', '2026-12-15', ['p', 'q']],
      ['2026-12-13', '2026-12-13', ['r']],
      ['undated', undefined, ['s']],
    ]);
    expect(result.count).toBe(4);
  });

  it('groups by list in input order, newest first inside a list', () => {
    const result = completedList(tasks, CTX, 'list');
    expect(result.groups.map((g) => [g.listId, g.items.map(label)])).toEqual([
      [L1, ['p', 'r']],
      [L2, ['q', 's']],
    ]);
  });
});

describe('custom smart lists', () => {
  const tasks = [
    at(L1, mk('a', { title: 'a', tags: ['Home', 'urgent'], due: '2026-12-15' })),
    at(L1, mk('b', { title: 'b', tags: ['home'], due: '2026-12-14T09:00:00Z' })),
    at(L2, mk('c', { title: 'c', tags: ['urgent'], due: '2026-12-20T09:00:00Z' })),
    at(L2, mk('d', { title: 'd', tags: ['home', 'urgent'], completed: true, due: '2026-12-15' })),
    at(L2, mk('e', { title: 'e' })),
    at(L1, mk('f', { title: 'f', due: '2026-12-15T10:00:00Z' })), // 11:00 local: overdue
  ];
  const run = (filter: Partial<SmartListFilter>) =>
    evaluateSmartList({ includeCompleted: false, ...filter }, tasks, CTX).groups.flatMap((g) =>
      g.items.map((i) => i.task.title)
    );

  it('no criteria: every open task', () => {
    expect(run({})).toEqual(['a', 'b', 'f', 'c', 'e']);
  });

  it('includeCompleted adds completed tasks', () => {
    expect(run({ includeCompleted: true })).toEqual(['a', 'b', 'f', 'c', 'd', 'e']);
  });

  it('tags: any / all, case-insensitive', () => {
    expect(run({ tags: { mode: 'any', values: ['HOME'] } })).toEqual(['a', 'b']);
    expect(run({ tags: { mode: 'all', values: ['home', 'Urgent'] } })).toEqual(['a']);
    expect(run({ tags: { mode: 'any', values: ['home', 'urgent'] }, includeCompleted: true })).toEqual([
      'a',
      'b',
      'c',
      'd',
    ]);
    expect(run({ tags: { mode: 'all', values: [] } })).toEqual(['a', 'b', 'f', 'c', 'e']);
  });

  it('date filters: today, overdue, scheduled, hasTime, range', () => {
    expect(run({ date: { kind: 'today' } })).toEqual(['a', 'f']);
    expect(run({ date: { kind: 'overdue' } })).toEqual(['b', 'f']);
    expect(run({ date: { kind: 'overdue' }, includeCompleted: true })).toEqual(['b', 'f']);
    expect(run({ date: { kind: 'scheduled' } })).toEqual(['a', 'b', 'f', 'c']);
    expect(run({ date: { kind: 'hasTime' } })).toEqual(['b', 'f', 'c']);
    expect(run({ date: { kind: 'range', start: '2026-12-15', end: '2026-12-20' } })).toEqual(['a', 'f', 'c']);
  });

  it('lists: only the chosen lists; an empty selection imposes no restriction', () => {
    expect(run({ listIds: [L2] })).toEqual(['c', 'e']);
    expect(run({ listIds: [] })).toEqual(['a', 'b', 'f', 'c', 'e']);
  });

  it('groups results by list and combines criteria', () => {
    const result = evaluateSmartList(
      { includeCompleted: false, tags: { mode: 'any', values: ['urgent'] }, date: { kind: 'scheduled' } },
      tasks,
      CTX
    );
    expect(result.groups.map((g) => [g.listId, g.items.map((i) => i.task.title)])).toEqual([
      [L1, ['a']],
      [L2, ['c']],
    ]);
    expect(result.count).toBe(2);
  });
});

describe('home tile counts', () => {
  it('come from the same functions as the lists', () => {
    const tasks = [
      at(L1, mk('a', { due: '2026-12-15' })),
      at(L1, mk('b', { due: '2026-12-18' })),
      at(L2, mk('c')),
      at(L2, mk('d', { completed: true, completedAt: '2026-12-15T09:00:00Z' })),
    ];
    const cards = [deck(1, '2026-12-15T09:00:00+00:00'), deck(2, '2026-12-19T09:00:00+00:00')];
    expect(homeCounts(tasks, cards, CTX)).toEqual({
      today: todayList(tasks, cards, CTX).count,
      scheduled: scheduledList(tasks, cards, CTX).count,
      all: allList(tasks).count,
      completed: completedList(tasks, CTX, 'date').count,
    });
    expect(homeCounts(tasks, cards, CTX)).toEqual({ today: 2, scheduled: 4, all: 3, completed: 1 });
  });
});
