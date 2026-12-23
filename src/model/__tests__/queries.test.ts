import {
  shiftDay,
  allList,
  completedList,
  deckDueInfo,
  deviceTimeZone,
  taskDueInfo,
  evaluateSmartList,
  fixedOffsetTimeZone,
  foldText,
  homeCounts,
  ianaTimeZone,
  localDayOf,
  scheduledList,
  searchTasks,
  tagIndex,
  taskKey,
  todayList,
  type DeckDue,
  type ListTask,
  type QueryContext,
  type SmartItem,
  type SmartListFilter,
} from '../queries';
import type { Task } from '../types';
import { mk } from './helpers';

const L1 = 'https://cloud.test/remote.php/dav/calendars/u/home/';
const L2 = 'https://cloud.test/remote.php/dav/calendars/u/work/';

/** 2026-12-15 11:30 local time in a UTC+1 zone (CET, no DST in December). */
const CTX: QueryContext = { now: new Date('2026-12-15T10:30:00Z'), timeZone: fixedOffsetTimeZone(60) };

const at = (listUrl: string, task: Task): ListTask => ({ listUrl, task });

/** Item label for compact assertions: task title, or "deck:<cardId>". */
const label = (item: SmartItem<DeckDue>) => (item.kind === 'task' ? item.task.title : `deck:${item.card.cardId}`);

const deck = (cardId: number, due: string, done: string | null = null): DeckDue => ({
  cardId,
  title: `Card ${cardId}`,
  due,
  done,
});

describe('time zones and days', () => {
  it('fixed offsets shift the local calendar day', () => {
    const zone = fixedOffsetTimeZone(60);
    expect(zone.parts(new Date('2026-12-14T23:30:00Z'))).toEqual({
      year: 2026,
      month: 12,
      day: 15,
      hour: 0,
      minute: 30,
    });
    expect(localDayOf(new Date('2026-12-14T23:30:00Z'), zone)).toBe('2026-12-15');
    expect(localDayOf(new Date('2026-12-14T23:30:00Z'), fixedOffsetTimeZone(0))).toBe('2026-12-14');
  });

  it('IANA zones follow daylight saving time', () => {
    const la = ianaTimeZone('America/Los_Angeles');
    // DST started on 2026-03-08: 07:30Z is 00:30 PDT on the 9th (it would be 23:30 PST on the 8th).
    expect(localDayOf(new Date('2026-03-09T07:30:00Z'), la)).toBe('2026-03-09');
    expect(la.parts(new Date('2026-01-09T07:30:00Z')).hour).toBe(23);
    expect(la.parts(new Date('2026-12-15T08:00:00Z')).hour).toBe(0); // midnight is 0, not 24
  });

  it('the device zone is the default and matches Date getters', () => {
    const d = new Date('2026-06-01T12:34:00Z');
    expect(deviceTimeZone.parts(d)).toEqual({
      year: d.getFullYear(),
      month: d.getMonth() + 1,
      day: d.getDate(),
      hour: d.getHours(),
      minute: d.getMinutes(),
    });
    expect(taskDueInfo('2026-06-01T12:34:00Z', { now: d })?.day).toBe(localDayOf(d, deviceTimeZone));
  });

  it('adds calendar days across month and year ends', () => {
    expect(shiftDay('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDay('2026-03-01', -1)).toBe('2026-02-28');
    expect(shiftDay('2028-02-28', 1)).toBe('2028-02-29');
  });

  it('taskDueInfo: all-day dates name a day; timed dates use the local day and time', () => {
    expect(taskDueInfo('2026-12-14', CTX)).toEqual({ day: '2026-12-14', allDay: true, overdue: true });
    expect(taskDueInfo('2026-12-15', CTX)).toEqual({ day: '2026-12-15', allDay: true, overdue: false });
    expect(taskDueInfo('2026-12-15T07:00:00Z', CTX)).toEqual({
      day: '2026-12-15',
      allDay: false,
      overdue: true, // 08:00 local, it is 11:30
      minutes: 8 * 60,
      instant: Date.parse('2026-12-15T07:00:00Z'),
    });
    expect(taskDueInfo('2026-12-15T11:00:00Z', CTX)?.overdue).toBe(false);
    expect(taskDueInfo('not a date', CTX)).toBeUndefined();
  });

  it('a Deck due at local 23:59 counts as date-only (nextcloud-api.md Part D)', () => {
    expect(deckDueInfo('2026-12-15T22:59:00+00:00', CTX)).toEqual({
      day: '2026-12-15',
      allDay: true,
      overdue: false,
    });
    expect(deckDueInfo('2026-12-15T22:59:30+00:00', CTX)?.allDay).toBe(true);
    expect(deckDueInfo('2026-12-15T22:58:00+00:00', CTX)?.allDay).toBe(false);
    // 23:59 UTC is 00:59 local the next day: timed, not date-only.
    expect(deckDueInfo('2026-12-15T23:59:00+00:00', CTX)).toMatchObject({ day: '2026-12-16', allDay: false });
  });

  it('a Deck due already mapped to the task format (YYYY-MM-DD, see src/data/deck) is all-day', () => {
    expect(deckDueInfo('2026-12-15', CTX)).toEqual({ day: '2026-12-15', allDay: true, overdue: false });
    expect(deckDueInfo('2026-12-14', CTX)).toEqual({ day: '2026-12-14', allDay: true, overdue: true });
    expect(deckDueInfo('2026-12-15T13:00:00Z', CTX)).toMatchObject({ day: '2026-12-15', allDay: false, minutes: 14 * 60 });
  });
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
    const card = items.find((i) => i.kind === 'deck' && i.card.cardId === 7);
    expect(card).toMatchObject({ kind: 'deck', key: 'deck:7', due: { allDay: true, day: '2026-12-15' } });
    const task = items.find((i) => i.kind === 'task' && i.task.uid === 'd');
    expect(task).toMatchObject({ kind: 'task', listUrl: L2, key: taskKey(L2, 'd'), depth: 0 });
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
      result.groups.map((g) => [g.listUrl, g.items.map((i) => `${'  '.repeat(i.depth)}${i.task.title}`)])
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
    expect(result.groups.map((g) => [g.listUrl, g.items.map(label)])).toEqual([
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
    expect(run({ listUrls: [L2] })).toEqual(['c', 'e']);
    expect(run({ listUrls: [] })).toEqual(['a', 'b', 'f', 'c', 'e']);
  });

  it('groups results by list and combines criteria', () => {
    const result = evaluateSmartList(
      { includeCompleted: false, tags: { mode: 'any', values: ['urgent'] }, date: { kind: 'scheduled' } },
      tasks,
      CTX
    );
    expect(result.groups.map((g) => [g.listUrl, g.items.map((i) => i.task.title)])).toEqual([
      [L1, ['a']],
      [L2, ['c']],
    ]);
    expect(result.count).toBe(2);
  });
});

describe('tags index', () => {
  it('maps each tag to its number of open tasks, case-insensitively, sorted', () => {
    const tasks = [
      at(L1, mk('a', { tags: ['Home', 'errand'] })),
      at(L2, mk('b', { tags: ['home', 'home'] })),
      at(L1, mk('c', { tags: ['Old', 'éclair'], completed: true })),
      at(L1, mk('d', { tags: ['zeta'] })),
    ];
    expect(tagIndex(tasks)).toEqual([
      { tag: 'éclair', count: 0 },
      { tag: 'errand', count: 1 },
      { tag: 'Home', count: 2 },
      { tag: 'Old', count: 0 },
      { tag: 'zeta', count: 1 },
    ]);
  });
});

describe('search', () => {
  const tasks = [
    at(L1, mk('a', { title: 'Café crème' })),
    at(L1, mk('b', { title: 'Shopping', notes: 'Buy CAFÉ beans', completed: true, completedAt: '2026-12-01T10:00:00Z' })),
    at(L2, mk('c', { title: 'Call', tags: ['Home'] })),
    at(L2, mk('d', { title: 'Docs', url: 'https://example.com/Straße' })),
    at(L2, mk('e', { title: 'Other' })),
  ];

  it('is case- and diacritic-insensitive over title and notes; open first, completed after', () => {
    const result = searchTasks(tasks, 'cafe');
    expect(result.open.map((i) => i.task.title)).toEqual(['Café crème']);
    expect(result.completed.map((i) => i.task.title)).toEqual(['Shopping']);
    expect(result.count).toBe(2);
  });

  it('matches tags and URLs; every word must match', () => {
    expect(searchTasks(tasks, 'home').open.map((i) => i.task.title)).toEqual(['Call']);
    expect(searchTasks(tasks, '#hom').open.map((i) => i.task.title)).toEqual(['Call']);
    expect(searchTasks(tasks, '#call').open).toEqual([]); // "#" searches tags only
    expect(searchTasks(tasks, 'strasse').open.map((i) => i.task.title)).toEqual(['Docs']);
    expect(searchTasks(tasks, 'cafe creme').open.map((i) => i.task.title)).toEqual(['Café crème']);
    expect(searchTasks(tasks, 'cafe other').count).toBe(0);
  });

  it('an empty query finds nothing', () => {
    expect(searchTasks(tasks, '   ')).toEqual({ open: [], completed: [], count: 0 });
  });

  it('foldText strips case and diacritics', () => {
    expect(foldText('Ærøskøbing Ćevapi ŁÓDŹ Straße')).toBe('aeroskobing cevapi lodz strasse');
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
