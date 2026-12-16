import { allList, evaluateSmartList, fixedOffsetTimeZone, todayList, type Task } from '../../../model';
import { dayLabel, defaultList, filterFrom, todayLabels } from '../logic';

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
