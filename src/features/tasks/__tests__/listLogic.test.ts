import { type Task, type TaskMap } from '../../../model';
import {
  planMove,
  moveBatch,
  blocksMove,
  datePatch,
  visibleList,
  activePosition,
  listRows,
  clearIds,
  bulkEdit,
  roots,
  filterRows,
  arrivingRows,
} from '../listLogic';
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
  ['manual', 'fbeadc'],
  ['title', 'acdbef'],
  ['created', 'badcfe'],
  ['due', 'acdbfe'],
] as const)('sort %s top-level rows and sibling groups', (sort, order) => {
  const rows = listRows(tasks, { collapsed: new Set(), showCompleted: false }, sort);
  expect(rows.map((r) => r.uid).join('')).toBe(order);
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
  expect(clearIds(map, 0, now)).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'h']);
  expect(clearIds(map, 1, now)).toEqual(['a', 'd', 'f', 'h']);
  expect(clearIds(map, 6, now)).toEqual(['a', 'd', 'f']);
  expect(clearIds(map, 12, now)).toEqual(['a', 'f']);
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
  expect(
    clearIds({ a: done('a', day), b: done('b', new Date(+day - 1)) }, 1, new Date(2026, 2, 31, 8)),
  ).toEqual(['b']);
});
test('ignore may alone', () => expect(parseDatePhrase('may', now, 'en')).toBeUndefined());

test('Return in a sorted list keeps the blank editor below the sibling subtree', () => {
  const map = { ...tasks, z: task('z', { title: '', sortOrder: 5 }) };
  const rows = listRows(map, { collapsed: new Set(), showCompleted: false }, 'title', { uid: 'z', after: 'a' });
  expect(rows.map((row) => row.uid)).toEqual(['a', 'c', 'd', 'z', 'b', 'e', 'f']);
});

const recurrence = { kind: 'structured', frequency: 'daily', interval: 1, end: { kind: 'never' } } as const;
test('untouched Date has no submit patch, explicit removal affects only dated tasks', () => {
  const map = {
    a: task('a', { due: '2026-01-08', recurrence }),
    b: task('b', { start: '2026-01-08', recurrence }),
  };
  expect(datePatch(undefined)).toBeUndefined();
  expect(bulkEdit(map, ['a', 'b'], {}, now)).toBe(map);
  const cleared = bulkEdit(map, ['a', 'b'], datePatch(null)!, now);
  expect(cleared.a.due).toBeUndefined();
  expect(cleared.a.recurrence).toBeUndefined();
  expect(cleared.b).toBe(map.b);
  expect(bulkEdit(map, ['a'], datePatch('2026-02-01')!, now).a.recurrence).toEqual(recurrence);
});
test('Clear All promotes a D1 advanced child and preserves its new date', () => {
  const completed = bulkEdit(
    { a: task('a'), b: task('b', { parentUid: 'a', due: '2026-01-07', recurrence }) },
    ['a'],
    'complete',
    now,
  );
  const rows = listRows(completed, { collapsed: new Set(), showCompleted: false }, 'manual');
  expect(rows.map(row => row.uid)).toEqual(['a', 'b']);
  const next = bulkEdit(completed, clearIds(completed, 0, now), 'clear', now);
  expect(Object.keys(next)).toEqual(['b']);
  expect(next.b.parentUid).toBeUndefined();
  expect(next.b).toMatchObject({ completed: false, due: '2026-01-08', recurrence });
});
test('Clear reparents younger descendants to the nearest surviving ancestor', () => {
  const map = {
    a: task('a'),
    b: task('b', { parentUid: 'a', completed: true, completedAt: '2024-01-01' }),
    c: task('c', { parentUid: 'b', completed: true, completedAt: '2026-01-01' }),
  };
  const next = bulkEdit(map, clearIds(map, 1, now), 'clear', now);
  expect(next.b).toBeUndefined();
  expect(next.c.parentUid).toBe('a');
});
test.each([
  'buy 3/4 plywood',
  'watch 24/7 monitoring',
  'mix 1/2 cup',
  'score 9/10',
  'ratio 3:4',
  'version 3.4',
  'pack 3-4 shirts',
  'march',
  '42',
])('ignore %s', (text) => expect(parseDatePhrase(text, now, 'en-US')).toBeUndefined());
const options = { collapsed: new Set<string>(), showCompleted: false };
test('sorted Return and Backspace keep both fields pinned until focus', () => {
  const before = {
    a: task('a', { title: 'Alpha' }),
    ...Object.fromEntries(
      Array.from({ length: 100 }, (_, i) => [String(i), task(String(i), { title: 'Bravo ' + i })]),
    ),
  };
  const after = { ...before, a: task('a', { title: 'Zulu' }), z: task('z', { title: '' }) };
  const position = {
    uid: 'z',
    after: 'a',
    order: listRows(before, options, 'title').map((r) => r.uid),
  };
  const order = (editing?: string, retiring?: string) =>
    listRows(after, options, 'title', activePosition(position, editing, retiring)).map((r) => r.uid);
  expect(order('z', 'a').slice(0, 2)).toEqual(['a', 'z']);
  expect(order('a', 'z').slice(0, 2)).toEqual(['a', 'z']);
  expect(order('a').at(-1)).toBe('a');
});
test('no actionable rows while loading, then Indent targets the visible sibling above', () => {
  const rows = listRows(tasks, options, 'manual');
  expect(visibleList(rows, false).rows).toEqual([]);
  expect(visibleList(rows, true).targets.get('a')).toBe('e');
});
test('refused edit blocks only the planned subtree', () => {
  const plan = planMove(tasks, ['a'], 'source', 'target');
  expect(blocksMove(plan, tasks, 'missing')).toBe(false);
  expect(blocksMove(plan, tasks, 'b')).toBe(false);
  expect(blocksMove(plan, tasks, 'c')).toBe(true);
});
test.each(['pending', 'none', 'unverified'] as const)(
  'retain %s outcome and original tuple on reopen',
  async (placement) => {
    const plan = planMove(tasks, ['a', 'b', 'f'], 'source', 'target');
    const result = await moveBatch(
      plan,
      async (_, uid) =>
        uid === 'b'
          ? {
              placement,
              moved: placement === 'pending' ? [uid] : [],
              remaining: [],
              failed: { message: 'Offline' },
            }
          : { placement: 'done', moved: [uid], remaining: [] },
    );
    expect(result.items.map((i) => i.status)).toEqual([
      'Moved',
      placement === 'none' ? 'Refused' : 'Partial',
      'Waiting',
    ]);
    expect(result.message).toContain('Offline');
    const retry = jest.fn(async () => ({ placement: 'done' as const, moved: [], remaining: [] }));
    const done = await moveBatch(result, retry);
    expect(retry.mock.calls).toEqual([
      ['source', 'b', 'target'],
      ['source', 'f', 'target'],
    ]);
    expect(done.items.every((i) => i.status === 'Moved')).toBe(true);
  },
);
test('a verified transfer is never replayed', async () => {
  const move = jest.fn(async () => ({ placement: 'done' as const, moved: ['a', 'c', 'd'], remaining: [] }));
  const batch = await moveBatch(planMove(tasks, ['a'], 'from', 'to'), move);
  expect(batch.items[0].status).toBe('Moved');
  await moveBatch(batch, move);
  expect(move).toHaveBeenCalledTimes(1);
});

test('a move queued offline is pending, not failed: the batch goes on and a retry leaves it alone', async () => {
  const plan = planMove(tasks, ['a', 'b'], 'source', 'target');
  const move = jest.fn(async (_: string, uid: string) =>
    uid === 'a'
      ? { placement: 'queued' as const, moved: [], remaining: [] }
      : { placement: 'done' as const, moved: [uid], remaining: [] },
  );
  const result = await moveBatch(plan, move);
  expect(result.items.map((i) => i.status)).toEqual(['Pending', 'Moved']);
  expect(result.message).toBeUndefined();
  await moveBatch({ ...result, items: result.items.map((i) => (i.uid === 'b' ? { ...i, status: 'Waiting' } : i)) }, move);
  expect(move.mock.calls.map((c) => c[1])).toEqual(['a', 'b', 'b']);
});

test('rows arriving through a queued move: this list\'s only, nested under their moving parent', () => {
  const rows = arrivingRows(
    [
      { listUrl: 'target', task: tasks.e },
      { listUrl: 'target', task: { ...tasks.a, parentUid: undefined }, moving: true },
      { listUrl: 'target', task: tasks.c, moving: true },
      { listUrl: 'other', task: tasks.d, moving: true },
    ],
    'target',
    true,
  );
  expect(rows.map((r) => [r.uid, r.depth, r.hasChildren])).toEqual([
    ['a', 0, true],
    ['c', 1, false],
  ]);
  const done = { listUrl: 'target', task: { ...tasks.b, completed: true }, moving: true };
  expect(arrivingRows([done], 'target', false)).toEqual([]);
});

test('undefined due is not an explicit clear', () => {
  expect(bulkEdit(tasks, ['a'], { due: undefined }, now)).toBe(tasks);
});
test('skip numeric amounts even when chrono merges them with another number', () => {
  expect(parseDatePhrase('buy 3/4 of 12', now, 'en-US')).toBeUndefined();
  expect(parseDatePhrase('buy 3/4 plywood tomorrow', now, 'en-US')).toEqual({
    title: 'buy 3/4 plywood',
    due: '2026-01-08',
  });
  expect(parseDatePhrase('call at 14:30', now, 'en-US')?.due).toBe(
    new Date(2026, 0, 7, 14, 30).toISOString(),
  );
  expect(parseDatePhrase('call on 3/4', now, 'en-US')?.due).toBeUndefined();
});

test.each(['watch 24/7 at 9', 'buy 3/4 at 10', 'mix 1/2 at 8', 'watch at 9 24/7'])(
  'reject combined %s',
  (text) => {
    expect(parseDatePhrase(text, now, 'en-US')).toBeUndefined();
  },
);
test.each([
  '24/7 at 9',
  'watch 24/7',
  '3/4 plywood',
  'read John 3:16',
  'call 14:30',
  'call 09:05',
  'tomorrow 14:30',
  '3.4 at 9',
  '3-4 at 9',
])('reject ambiguous %s', (text) => {
  expect(parseDatePhrase(text, now, 'en-US')).toBeUndefined();
});
test('reject the whole localized fraction and time', () => {
  expect(parseDatePhrase('appeler le 3/4 à 9h', now, 'fr-FR')).toBeUndefined();
});
test.each([
  ['Call mom tomorrow at 5pm', 'en', new Date(2026, 0, 8, 17).toISOString()],
  ['morgen um 9', 'de', new Date(2026, 0, 8, 9).toISOString()],
  ['Mar 4 at noon', 'en', new Date(2026, 2, 4, 12).toISOString()],
  ['in 3 Stunden', 'de', new Date(2026, 0, 7, 11).toISOString()],
  ['à 14:30', 'fr', new Date(2026, 0, 7, 14, 30).toISOString()],
  ['14 Uhr', 'de', new Date(2026, 0, 7, 14).toISOString()],
  ['Mar 4', 'en', '2026-03-04'],
  ['next Friday', 'en', '2026-01-16'],
  ['3/4/2027', 'en', '2027-03-04'],
])('retain %s', (text, locale, due) => expect(parseDatePhrase(text, now, locale)?.due).toBe(due));
test('reject a bare hour merged into a German date', () => {
  expect(parseDatePhrase('morgen 9', now, 'de')).toBeUndefined();
});

test('destination evidence overrides missing', async () => {
  const move = jest.fn(async () => ({
    placement: 'none' as const,
    moved: [],
    remaining: ['a'],
    failed: { message: 'The task no longer exists' },
  }));
  const batch = await moveBatch(planMove(tasks, ['a'], 'from', 'to'), move, () => ({}), () => tasks);
  expect(batch.items[0]).toMatchObject({ status: 'Moved' });
  expect(new Set(batch.items[0].transferred)).toEqual(new Set(['a', 'c', 'd']));
  const done = await moveBatch(batch, move);
  expect(done.items[0].status).toBe('Moved');
  expect(move).toHaveBeenCalledTimes(1);
});

test('bulk day edits preserve individual local times until a common time is chosen', () => {
  const at = (day: number, hour: number) => new Date(2026, 0, day, hour, 15).toISOString();
  const map = { a: task('a', { due: at(1, 17) }), b: task('b', { due: at(2, 9) }), c: task('c') };
  const ids = Object.keys(map);
  const moved = bulkEdit(map, ids, datePatch('2026-01-11')!, now);
  expect(Object.values(moved).map(t => t.due)).toEqual([at(11, 17), at(11, 9), '2026-01-11']);
  const timed = bulkEdit(map, ids, datePatch(at(11, 12))!, now);
  expect(Object.values(timed).map(t => t.due)).toEqual(ids.map(() => at(11, 12)));
});

test('completed ancestors provide context for open descendants and respect collapse', () => {
  const map = {
    a: task('a', { completed: true }),
    b: task('b', { completed: true, parentUid: 'a' }),
    c: task('c', { parentUid: 'b' }),
    d: task('d', { completed: true, parentUid: 'a' }),
  };
  const visible = (...ids: string[]) =>
    listRows(map, { collapsed: new Set(ids), showCompleted: false }, 'manual').map(r => r.uid);
  expect(visible()).toEqual(['a', 'b', 'c']);
  expect(visible('b')).toEqual(['a', 'b']);
  const [collapsed] = listRows(map, { collapsed: new Set(['a']), showCompleted: false }, 'manual');
  expect(collapsed.collapsedCount).toBe(2);
});

test('accepting the Tomorrow suggestion replaces a timed due with the exact all-day value', () => {
  const clock = new Date(2026, 0, 11, 12);
  const a = task('a', { due: new Date(2026, 0, 11, 17, 15).toISOString() });
  const suggestion = parseDatePhrase('Pay bill tomorrow', clock, 'en-US')!;
  expect(bulkEdit({ a }, ['a'], { due: suggestion.due }, clock).a.due).toBe('2026-01-12');
});

describe('collapsed subtask count', () => {
  const tree = (eDone = false): TaskMap => ({
    a: task('a'),
    b: task('b', { parentUid: 'a' }),
    c: task('c', { parentUid: 'b' }),
    d: task('d', { parentUid: 'b' }),
    e: task('e', { parentUid: 'd', completed: eDone }),
  });
  const countOf = (map: TaskMap, showCompleted: boolean) =>
    listRows(map, { collapsed: new Set(['a']), showCompleted }, 'manual')[0].collapsedCount;

  test('collapsed parent counts all descendants', () => {
    expect(countOf(tree(), true)).toBe(4);
  });

  test('hidden completed descendants are not counted', () => {
    expect(countOf(tree(true), false)).toBe(3);
  });
});

describe('list search', () => {
  const searchTasks: TaskMap = {
    trip: task('trip', { title: 'Plan trip' }),
    hotel: task('hotel', { title: 'Book hotel', parentUid: 'trip' }),
    room: task('room', { title: 'Pick a room', parentUid: 'hotel', notes: 'Ask for a quiet café view' }),
    bags: task('bags', { title: 'Pack bags', parentUid: 'trip' }),
    rent: task('rent', { title: 'Pay rent', sortOrder: 2 }),
  };
  const rows = listRows(searchTasks, { collapsed: new Set(), showCompleted: false }, 'manual');
  const uids = (query: string) => filterRows(rows, searchTasks, query).map((r) => r.uid);

  test('filterRows keeps matches and their ancestors', () => {
    expect(uids('room')).toEqual(['trip', 'hotel', 'room']);
    expect(uids('pa')).toEqual(['trip', 'bags', 'rent']);
    expect(uids('rent')).toEqual(['rent']);
    expect(uids('nothing')).toEqual([]);
  });

  test('filterRows ignores case and diacritics', () => {
    expect(uids('PACK')).toEqual(['trip', 'bags']);
    expect(uids('CAFE')).toEqual(['trip', 'hotel', 'room']); // in the notes, with an accent
    expect(uids('  hotel ')).toEqual(['trip', 'hotel']);
  });

  test('filterRows keeps the rows being edited, with their ancestors', () => {
    const draft = { ...searchTasks, blank: task('blank', { title: '', parentUid: 'hotel', sortOrder: 2 }) };
    const all = listRows(draft, { collapsed: new Set(), showCompleted: false }, 'manual');
    expect(filterRows(all, draft, 'rent', ['blank', undefined]).map((r) => r.uid)).toEqual([
      'trip',
      'hotel',
      'blank',
      'rent',
    ]);
  });

  test('blank query returns rows unchanged', () => {
    expect(filterRows(rows, searchTasks, '')).toBe(rows);
    expect(filterRows(rows, searchTasks, '  \t')).toBe(rows);
  });
});
