import { tagColor } from '../../../ui/tagColor';
import { buildHome, moveRows, myTags, replaceGroup } from '../home';

const lists = ['a', 'b', 'c', 'd'].map((id, order) => ({
  id, name: id, color: '#007AFF', order, readOnly: false,
}));
const group = { id: 'g', name: 'Group', position: 1, listIds: ['d', 'missing', 'b'] };
const now = new Date(2026, 6, 1);
const tasks = [false, true].map((completed, i) => ({
  listId: 'b',
  task: { uid: String(i), title: 'task', sortOrder: i, completed, tags: ['Work'], due: '2026-07-01' },
}));
const card = { kind: 'deckCard' as const, boardId: 'b1', boardTitle: '', columnId: 'c3', cardId: 'k2',
  title: '', due: '2026-06-30', done: null };
const smart = { id: 's', name: 'Work', icon: 'star', color: '#123456',
  filter: { includeCompleted: true, listIds: ['b'] } };
const data = buildHome({ lists, tasks, dueItems: [card, { ...card, cardId: 'k4', due: '2026-07-02' }] },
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
  expect(moveRows(data.rows, 2, 4)?.orders).toEqual([{ id: 'd', order: 1 }, { id: 'b', order: 3 }]);
  expect(moveRows(data.rows, 2, 3)).toBeUndefined();
});
test('drag top-level list across group keeps group position relative to siblings', () => {
  const change = moveRows(data.rows, 4, 0);
  expect(change?.groups[0].position).toBe(2);
  expect(change?.orders).toEqual([{ id: 'c', order: 0 }, { id: 'a', order: 2 }]);
});
test('adding a member removes it from the previous group, deleting a group releases members', () => {
  const other = { id: 'h', name: 'Other', listIds: ['b'] };
  const groups = replaceGroup([group], other);
  expect(groups[0].listIds).toEqual(['d', 'missing']);
  expect(replaceGroup(groups, other, true)).toEqual(groups.slice(0, 1));
});

test('calendars with tied orders acquire stable positions after a move', () => {
  const unordered = lists.map(l => ({ ...l, order: 0 }));
  const { rows } = buildHome({ lists: unordered, tasks: [], dueItems: [] }, [], [], now);
  // Renumbered 0, 1, 2, 3; b already has 0.
  expect(moveRows(rows, 0, 4)?.orders).toEqual([{ id: 'c', order: 1 }, { id: 'd', order: 2 }, { id: 'a', order: 3 }]);
});

test('All counts the open child without counting its completed context', () => {
  const child = { ...tasks[0], task: { ...tasks[0].task, parentUid: tasks[1].task.uid } };
  expect(buildHome({ lists, tasks: [tasks[1], child], dueItems: [] }, [], [], now).counts.all).toBe(1);
});

test('a drag writes the orders of the lists that moved', () => {
  const { rows } = buildHome({ lists: lists.slice(0, 3), tasks: [], dueItems: [] }, [], [], now);
  expect(moveRows(rows, 0, 2)!.orders).toEqual([{ id: 'b', order: 0 }, { id: 'a', order: 1 }]);
  expect(moveRows(rows, 2, 3)).toBeUndefined();
});

test('myTags merges task tags and deck labels once, deck spelling first', () => {
  // The labels of two boards: "work" on the first, "WORK" on the second.
  const labels = [
    { id: 'l1', boardId: 'b1', title: 'work', color: '#00FF00' }, { id: 'l2', boardId: 'b1', title: 'Zed', color: '#0000FF' },
    { id: 'l3', boardId: 'b2', title: 'WORK', color: '#FF0000' },
  ];
  const result = myTags([{ tag: 'Work', count: 3 }, { tag: 'Äpfel', count: 1 }], labels);
  expect(result.map(t => [t.key, t.tag, t.color])).toEqual([
    ['äpfel', 'Äpfel', tagColor('Äpfel', [])], ['work', 'work', '#00FF00'], ['zed', 'Zed', '#0000FF'],
  ]);
});
