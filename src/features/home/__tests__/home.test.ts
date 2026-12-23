import { tagColor } from '../../../ui/tagColor';
import { applyChange, applyMove, buildHome, moveRows, myTags, placeGroups, replaceGroup } from '../home';

const lists = ['a', 'b', 'c', 'd'].map((url, order) => ({
  url, displayName: url, order, readOnly: false,
}));
const group = { id: 'g', name: 'Group', position: 1, listUrls: ['d', 'missing', 'b'] };
const now = new Date(2026, 6, 1);
const tasks = [false, true].map((completed, i) => ({
  listUrl: 'b',
  task: { uid: String(i), title: 'task', sortOrder: i, completed, tags: ['Work'], due: '2026-07-01' },
}));
const card = { kind: 'deckCard' as const, boardId: 1, boardTitle: '', stackId: 3, cardId: 2,
  title: '', due: '2026-06-30', done: null };
const smart = { id: 's', name: 'Work', icon: 'star', color: '#123456',
  filter: { includeCompleted: true, listUrls: ['b'] } };
const data = buildHome({ lists, tasks, dueItems: [card, { ...card, cardId: 4, due: '2026-07-02' }] },
  [group], [smart], now);

test('tile counts include cards only in dated queries and respect completed status', () => {
  expect(data.counts).toEqual({ today: 2, scheduled: 3, all: 1, completed: 1 });
  expect(data.tags).toEqual([{ tag: 'Work', count: 1 }]);
  expect(data.smart[0].count).toBe(2);
});
test('group by local position but use server order within group and ignore missing members', () => {
  expect(data.rows.map(row => [row.key, row.count])).toEqual([
    ['list:a', 0], ['group:g', 1], ['list:b', 1], ['list:d', 0], ['list:c', 0],
  ]);
});
test('drag group to end as one block, persist position without changing calendar order', () => {
  const change = moveRows(data.rows, 1, 5);
  expect(change?.groups[0].position).toBe(2);
  expect(change?.orders).toEqual([]);
  expect(buildHome({ lists, tasks, dueItems: [] }, change!.groups, [], now).rows.map(r => r.key))
    .toEqual(['list:a', 'list:c', 'group:g', 'list:b', 'list:d']);
});
test('drag within a group updates only its calendars and does not change membership', () => {
  expect(moveRows(data.rows, 2, 4)?.orders).toEqual([{ url: 'd', order: 1 }, { url: 'b', order: 3 }]);
  expect(moveRows(data.rows, 2, 3)).toBeUndefined();
});
test('drag top-level list across group keeps group position relative to siblings', () => {
  const change = moveRows(data.rows, 4, 0);
  expect(change?.groups[0].position).toBe(2);
  expect(change?.orders).toEqual([{ url: 'c', order: 0 }, { url: 'a', order: 2 }]);
});
test('adding a member removes it from the previous group, deleting a group releases members', () => {
  const other = { id: 'h', name: 'Other', listUrls: ['b'] };
  const groups = replaceGroup([group], other);
  expect(groups[0].listUrls).toEqual(['d', 'missing']);
  expect(replaceGroup(groups, other, true)).toEqual(groups.slice(0, 1));
});

test('calendars without orders acquire stable positions after a move', () => {
  const unordered = lists.map(l => ({ ...l, order: undefined }));
  const { rows } = buildHome({ lists: unordered, tasks: [], dueItems: [] }, [], [], now);
  expect(moveRows(rows, 0, 4)?.orders).toEqual([
    { url: 'b', order: 0 }, { url: 'c', order: 1 }, { url: 'd', order: 2 }, { url: 'a', order: 3 },
  ]);
});

test('All counts the open child without counting its completed context', () => {
  const child = { ...tasks[0], task: { ...tasks[0].task, parentUid: tasks[1].task.uid } };
  expect(buildHome({ lists, tasks: [tasks[1], child], dueItems: [] }, [], [], now).counts.all).toBe(1);
});

test('applyMove moves a root list below the next root', () => {
  // rows: a, group g, b, d (children of g), c
  expect(applyMove(data.rows, 0, 2).map(r => r.key)).toEqual(['group:g', 'list:b', 'list:d', 'list:a', 'list:c']);
});
test('applyMove moves a group together with its children', () => {
  expect(applyMove(data.rows, 1, 5).map(r => r.key)).toEqual(['list:a', 'list:c', 'group:g', 'list:b', 'list:d']);
});
test('applyMove returns the same array for a no-op drop', () => {
  expect(applyMove(data.rows, 2, 3)).toBe(data.rows);
  expect(applyMove(data.rows, 9, 0)).toBe(data.rows);
});

test('a second drag before the first is saved writes orders relative to the first', () => {
  const { rows } = buildHome({ lists: lists.slice(0, 3), tasks: [], dueItems: [] }, [], [], now);
  const first = moveRows(rows, 0, 2)!;
  expect(first.orders).toEqual([{ url: 'b', order: 0 }, { url: 'a', order: 1 }]);
  const shown = applyChange(applyMove(rows, 0, 2), first);
  expect(shown.map(r => r.key)).toEqual(['list:b', 'list:a', 'list:c']);
  const second = moveRows(shown, 2, 0)!;
  expect(second.orders).toEqual([{ url: 'c', order: 0 }, { url: 'b', order: 1 }, { url: 'a', order: 2 }]);
  expect(applyChange(applyMove(shown, 2, 0), second).map(r => r.key)).toEqual(['list:c', 'list:b', 'list:a']);
});

test('pending rows carry the account order their list orders give, so groups are placed against it', () => {
  // rows: a, g (c), b, d. Dragging d to the top writes d 0, a 1, b 3 and moves g to root index 2.
  const grouped = { id: 'g', name: 'G', listUrls: ['c'], position: 1 };
  const { rows } = buildHome({ lists, tasks: [], dueItems: [] }, [grouped], [], now);
  const change = moveRows(rows, 4, 0)!;
  const shown = applyChange(applyMove(rows, 4, 0), change);
  expect(shown.map(r => r.key)).toEqual(['list:d', 'list:a', 'group:g', 'list:c', 'list:b']);
  expect(shown.flatMap(r => r.kind === 'list' ? [[r.list.url, r.accountIndex]] : []))
    .toEqual([['d', 0], ['a', 1], ['c', 2], ['b', 3]]);
  // A group edit saved while the drag is queued keeps the dragged position.
  expect(placeGroups(shown, [change.groups[0]])[0].position).toBe(change.groups[0].position);
});

test('myTags merges task tags and deck labels once, deck spelling first', () => {
  const boards = [
    { id: 1, title: 'B', color: '', archived: false, canManage: true, labels: [
      { id: 1, title: 'work', color: '00FF00' }, { id: 2, title: 'Zed', color: '0000FF' }] },
    { id: 2, title: 'C', color: '', archived: false, canManage: true, labels: [{ id: 3, title: 'WORK', color: 'FF0000' }] },
  ];
  const result = myTags([{ tag: 'Work', count: 3 }, { tag: 'Äpfel', count: 1 }], boards);
  expect(result.map(t => [t.key, t.tag, t.color])).toEqual([
    ['äpfel', 'Äpfel', tagColor('Äpfel', [])], ['work', 'work', '#00FF00'], ['zed', 'Zed', '#0000FF'],
  ]);
});
