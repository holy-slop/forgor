import { type Task, type TaskMap } from '../../../model';
import { moveBatch, groupsFor, clearIds, bulkEdit, roots } from '../listLogic';
import { parseDatePhrase } from '../parseDatePhrase';

const now = new Date(2026, 0, 7, 8);
const task = (uid: string, props: Partial<Task> = {}): Task => ({
  uid,
  title: uid,
  completed: false,
  sortOrder: 1,
  tags: [],
  ...props,
});
const tasks: TaskMap = {
  a: task('a', { sortOrder: 4, due: '2026-01-08', createdAt: '2025-01-01' }),
  b: task('b', { due: '2026-01-09', createdAt: '2024-01-01' }),
  c: task('c', { parentUid: 'a', sortOrder: 3, due: '2026-01-01' }),
  d: task('d', { parentUid: 'a' }),
  e: task('e'),
  f: task('f', { sortOrder: 0 }),
};
test.each([
  ['manual', 'fe', 'badc'],
  ['title', 'ef', 'acdb'],
  ['created', 'fe', 'badc'],
  ['due', 'fe', 'acdb'],
] as const)('sort %s within sections and sibling groups', (sort, first, second) => {
  const groups = groupsFor(
    tasks,
    { collapsed: new Set(), showCompleted: false },
    sort,
    [{ id: 'one', order: 0, name: 'One' }],
    { a: 'one', b: 'one', c: 'old' },
  );
  expect(groups.map((g) => g.rows.map((r) => r.uid).join(''))).toEqual([first, second]);
});
test('bulk actions include descendants only for cascading operations', () => {
  expect(roots(tasks, ['c', 'a', 'b'])).toEqual(['a', 'b']);
  const tagged = bulkEdit(tasks, ['a', 'b'], { tags: ['Work', 'work'] }, now);
  expect(tagged.a.tags).toEqual(['Work']);
  expect(tagged.c).toBe(tasks.c);
  expect(bulkEdit(tasks, ['a'], { due: '2026-01-11' }, now).a.due).toBe('2026-01-11');
  expect(bulkEdit(tasks, ['a'], 'complete', now).c.completed).toBe(true);
  expect(bulkEdit(tasks, ['a'], 'delete', now).d).toBeUndefined();
});
test('strict calendar cutoffs, unknown timestamps and protected descendants', () => {
  const done = (id: string, date?: string, parentUid?: string) =>
    task(id, { completed: true, completedAt: date, parentUid });
  const map = {
    a: done('a', '2023-01-01'),
    b: done('b', '2026-01-01', 'a'),
    c: done('c'),
    d: done('d', '2025-06-01'),
    e: done('e', new Date(2025, 11, 7, 8).toISOString()),
    f: done('f', '2024-01-01'),
    g: task('g', { parentUid: 'f' }),
    h: done('h', '2025-11-30'),
  };
  expect(clearIds(map, 0, now)).toEqual(['a', 'b', 'c', 'd', 'e', 'h']);
  expect(clearIds(map, 1, now)).toEqual(['d', 'h']);
  expect(clearIds(map, 6, now)).toEqual(['d']);
  expect(clearIds(map, 12, now)).toEqual([]);
});
test.each([
  ['tomorrow 5pm', 'en-US', new Date(2026, 0, 8, 17).toISOString()],
  ['next monday', 'en-GB', '2026-01-12'],
  ['on friday at 9', 'en-US', new Date(2026, 0, 9, 9).toISOString()],
  ['demain', 'fr-FR', '2026-01-08'],
  ['morgen', 'de-DE', '2026-01-08'],
  ['today', 'en', '2026-01-07'],
  ['in 3 days', 'en', '2026-01-10'],
  ['5pm', 'en', new Date(2026, 0, 7, 17).toISOString()],
  ['at 9', 'en', new Date(2026, 0, 7, 9).toISOString()],
])('extract %s', (phrase, locale, due) => {
  expect(parseDatePhrase('call ' + phrase + ' home', now, locale)).toEqual({ title: 'call home', due });
});
test('ignore ordinary words', () => expect(parseDatePhrase('may I call', now, 'en')).toBeUndefined());

test('age cutoff clamps March 31 to February 28 at the same local time', () => {
  const day = new Date(2026, 1, 28, 8);
  const done = (id: string, date: Date) => task(id, { completed: true, completedAt: date.toISOString() });
  expect(clearIds({ a: done('a', day), b: done('b', new Date(+day - 1)) }, 1, new Date(2026, 2, 31, 8))).toEqual([
    'b',
  ]);
});
test('move stops at first partial transfer and retries from the same root', async () => {
  const move = jest.fn(async (id: string) => ({
    placement: id === 'b' ? ('pending' as const) : ('done' as const),
    moved: [id],
    remaining: [],
  }));
  const remaining = await moveBatch(['a', 'b', 'c'], move);
  expect(remaining).toEqual(['b', 'c']);
  expect(move.mock.calls).toEqual([['a'], ['b']]);
  expect(await moveBatch(remaining, async (id) => ({ placement: 'done', moved: [id], remaining: [] }))).toEqual(
    [],
  );
});
test('ignore may alone', () => expect(parseDatePhrase('may', now, 'en')).toBeUndefined());

test('Return in a sorted list keeps the blank editor below the sibling subtree', () => {
  const map = { ...tasks, z: task('z', { title: '', sortOrder: 5 }) };
  const [group] = groupsFor(
    map,
    { collapsed: new Set(), showCompleted: false },
    'title',
    [],
    {},
    { uid: 'z', after: 'a' },
  );
  expect(group.rows.map((row) => row.uid)).toEqual(['a', 'c', 'd', 'z', 'b', 'e', 'f']);
});
