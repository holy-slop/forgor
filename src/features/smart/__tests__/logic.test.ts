import { sectionsFor, pinRows } from '../sections';
import { allList, evaluateSmartList, fixedOffsetTimeZone, todayList, type Card, type Task } from '../../../model';
import { cardsWithLabel, dayLabel, defaultList, filterFrom, todayLabels } from '../logic';

const ctx = { now: new Date('2026-12-30T10:00Z'), timeZone: fixedOffsetTimeZone(0) };
const items = [
  undefined,
  '2026-12-30',
  '2026-12-30T11:59Z',
  '2026-12-30T12:00Z',
  '2026-12-30T17:00Z',
  '2026-12-31',
  '2027-01-01',
].map((due, i) => ({
  listUrl: 'a',
  task: { uid: String(i), title: 'x', due, tags: ['A', 'b'], sortOrder: i, completed: false } as Task,
}));
test('part of day boundaries and calendar headers across year end', () => {
  expect(todayList(items, [], ctx).groups.map((g) => [todayLabels[g.id], g.items.length])).toEqual([
    ['All-Day', 1],
    ['Morning', 1],
    ['Afternoon', 1],
    ['Tonight', 1],
  ]);
  expect(
    ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-04'].map((d) => dayLabel(d, '2026-12-30')),
  ).toEqual(['Today', 'Tomorrow', 'Friday', 'Jan 4, 2027']);
});
test('first writable list or none', () => {
  const lists = [
    { url: 'a', readOnly: true },
    { url: 'b', readOnly: false },
    { url: 'c', readOnly: false },
  ];
  expect(defaultList(lists)).toBe('b');
  expect(defaultList(lists.slice(0, 1))).toBeUndefined();
});
test('rolling date intersects time and tag filters, including after midnight', () => {
  const draft = {
    date: 'next',
    days: '2',
    time: 'noTime',
    tags: ['a', 'B'],
    mode: 'all',
    listUrls: ['a'],
    includeCompleted: false,
  } as const;
  const filter = filterFrom(draft);
  expect(filter).toEqual({
    date: { kind: 'next', days: 2 },
    time: 'noTime',
    tags: { values: ['a', 'B'], mode: 'all' },
    listUrls: ['a'],
    includeCompleted: false,
  });
  expect(evaluateSmartList(filter, items, ctx).groups[0].items.map((t) => t.task.uid)).toEqual(['1', '5']);
  expect(
    evaluateSmartList(filter, items, { ...ctx, now: new Date('2026-12-31T00:00Z') }).groups[0].items.map(
      (t) => t.task.uid,
    ),
  ).toEqual(['5', '6']);
  expect(evaluateSmartList(filterFrom({ ...draft, date: 'noDate' }), items, ctx).count).toBe(1);
  expect(evaluateSmartList(filterFrom({ ...draft, date: 'today', time: 'hasTime' }), items, ctx).count).toBe(
    3,
  );
  expect(evaluateSmartList(filterFrom({ ...draft, date: 'any' }), items, ctx).count).toBe(4);
});
test('All can include completed', () => {
  const done = [{ listUrl: 'a', task: { ...items[0].task, completed: true } }];
  expect(allList(done).count).toBe(0);
  expect(allList(done, true).count).toBe(1);
});

test('search combines open and completed by list without conflating UIDs', () => {
  const tasks = [
    items[0],
    { ...items[1], listUrl: 'b' },
    { ...items[0], listUrl: 'b', task: { ...items[0].task, completed: true } },
  ];
  const groups = sectionsFor('search:x', { tasks, dueItems: [] }, ctx.now, false);
  expect(groups.map((g) => g.items.length)).toEqual([1, 2]);
  expect(new Set(groups.flatMap((g) => g.items.map((i) => i.key))).size).toBe(3);
});
test('scheduled headers carry the exact calendar date', () => {
  const groups = sectionsFor(
    'smart:Scheduled',
    { tasks: items, dueItems: [] },
    new Date('2026-12-30T12:00:00'),
    false,
  );
  expect(groups.find((g) => g.title === 'Tomorrow')?.day).toBe('2026-12-31');
});

test('Return keeps a draft next to its source, without duplicates or resurrecting deleted tasks', () => {
  const groups = sectionsFor('smart:All', { tasks: items, dueItems: [] }, ctx.now, false);
  const [first, second, third] = groups[0].items;
  if (third.kind !== 'task') throw Error();
  const pin = { section: groups[0], item: third, after: first.key };
  expect(pinRows(groups, [pin], () => third.task)[0].items.slice(0, 3)).toEqual([first, third, second]);
  expect(pinRows([], [pin], () => undefined)).toEqual([]);
});

test('completed day is only a heading, and tag selections intersect across lists', () => {
  const tasks = [
    { ...items[1], task: { ...items[1].task, completed: true, completedAt: ctx.now.toISOString() } },
  ];
  const snap = { tasks, dueItems: [] };
  expect(sectionsFor('smart:Completed', snap, ctx.now, false)[0].day).toBeUndefined();
  expect(sectionsFor('tag:A', snap, ctx.now, false, undefined, ['b'])).toHaveLength(1);
  expect(sectionsFor('tag:A', snap, ctx.now, false, undefined, ['missing'])).toHaveLength(0);
});
test('a lingering first row stays first', () => {
  const groups = sectionsFor('smart:All', { tasks: items, dueItems: [] }, ctx.now, false);
  const first = groups[0].items[0];
  if (first.kind !== 'task') throw Error();
  expect(
    pinRows(groups, [{ section: groups[0], item: first, after: '' }], () => first.task)[0].items[0],
  ).toEqual(first);
});

test('editing a saved fixed range preserves it until a new date filter is chosen', () => {
  const range = { kind: 'range', start: '2026-12-01', end: '2026-12-31' } as const;
  const f = {
    date: 'range',
    range,
    days: '7',
    tags: [],
    listUrls: [],
    mode: 'any',
    includeCompleted: false,
    time: 'any',
  } as const;
  expect(filterFrom(f).date).toEqual(range);
  expect(filterFrom({ ...f, date: 'any' }).date).toBeUndefined();
});

test('Scheduled inserts a synthetic Today before future sections through handoff and save', () => {
  const now = new Date('2026-12-28T12:00:00');
  const days = ['2026-12-28', '2026-12-29', '2026-12-31'];
  const tasks = days.map((due, i) => ({ ...items[i], task: { ...items[i].task, due } }));
  const scheduled = (start: number) =>
    sectionsFor('smart:Scheduled', { tasks: tasks.slice(start), dueItems: [] }, now, false);
  const saved = scheduled(0);
  const item = saved[0].items[0];
  if (item.kind !== 'task') throw Error();
  const pin = { section: saved[0], item };
  for (const groups of [
    pinRows(scheduled(1), [pin], () => item.task),
    pinRows(saved, [pin], () => item.task),
    saved,
  ])
    expect(groups.map((g) => g.day)).toEqual(days);
});

test('All retains completed context only in the list with the open child', () => {
  const parent = { ...items[0].task, completed: true };
  const tasks = [
    { listUrl: 'a', task: parent },
    { listUrl: 'b', task: parent },
    { listUrl: 'b', task: { ...items[1].task, parentUid: parent.uid } },
  ];
  const groups = sectionsFor('smart:All', { tasks, dueItems: [] }, ctx.now, false);
  expect(groups).toMatchObject([{ listUrl: 'b', items: [{ depth: 0 }, { depth: 1 }] }]);
});

test('All keeps the last lingering child under its completed parent until both disappear', () => {
  const tasks = items.slice(0, 3).map(({ task }, i) => ({
    listUrl: 'a', task: { ...task, completed: i === 0, parentUid: i === 1 ? '0' : undefined },
  }));
  const rows = (keys?: Set<string>) =>
    sectionsFor('smart:All', { tasks, dueItems: [] }, ctx.now, false, undefined, [], keys)[0].items;
  const before = rows();
  expect(before.map(i => i.kind === 'task' && i.depth)).toEqual([0, 1, 0]);
  tasks[1].task.completed = true;
  const layout = (row: typeof before[number]) => [row.key, row.kind === 'task' && row.depth];
  expect(rows(new Set([before[1].key])).map(layout)).toEqual(before.map(layout));
  expect(rows().map(layout)).toEqual([layout(before[2])]);
});

test('cardsWithLabel matches label titles case-insensitively and skips archived cards', () => {
  const label = (id: string, title: string) => ({ id, boardId: id[0], title, color: '#317CCC' });
  const card = (id: string, labelIds: string[], archived = false) =>
    ({ id, title: 'Card ' + id, labelIds, archived }) as Card;
  const column = (id: string, cards: Card[]) => ({ id, boardId: id[0], title: 'S', order: 0, cards });
  const boards = [
    { labels: [label('1a', 'Home'), label('1b', 'Work')], columns: [
      column('1x', [card('c1', ['1a']), card('c2', ['1a'], true), card('c3', [])]),
      column('1y', [card('c4', ['1a', '1b'])]),
    ] },
    { labels: [label('2a', 'HOME'), label('2b', 'homework')], columns: [column('2x', [card('c5', ['2a']), card('c6', ['2b'])])] },
  ];
  expect(cardsWithLabel(boards, 'home').map((c) => c.id)).toEqual(['c1', 'c4', 'c5']);
  expect(cardsWithLabel(boards, ' Work ')).toEqual([boards[0].columns[1].cards[0]]);
  expect(cardsWithLabel(boards, 'garden')).toEqual([]);
});
