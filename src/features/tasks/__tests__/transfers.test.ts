import { AccountStore } from '../../../data/accountStore';
import { MemoryKeyValueStore } from '../../../data/local';
import { MemoryTodoStore } from '../../../data/memoryStore';
import { createTodoIcs, parseTodo, reparent, type Task } from '../../../model';
import { clearVerified, moveBatch, planMove } from '../listLogic';

const from = 'memory://test/a/',
  to = 'memory://test/b/';
async function setup(tree = false) {
  const todos = new MemoryTodoStore(from, [to]);
  for (const uid of ['a', 'b', 'c']) {
    const task: Task = {
      uid,
      title: uid,
      tags: [],
      sortOrder: 1,
      completed: tree && uid === 'b',
      parentUid: tree ? ({ b: 'a', c: 'b' } as Record<string, string>)[uid] : undefined,
    };
    todos.seed(uid, createTodoIcs(task, new Date()));
  }
  const store = new AccountStore({
    todos,
    local: new MemoryKeyValueStore(),
    lists: {
      listTaskLists: async () =>
        [from, to].map((url, order) => ({ url, order, displayName: url, readOnly: false })),
    },
  });
  await store.refresh({ full: true });
  const controller = store.controllerFor(from);
  return { todos, store, controller, current: () => controller.getSnapshot().ui.tasks };
}

test.each(['412', 'offline', 'success'])('Clear waits for child PUT %s', async (outcome) => {
  const { todos, controller } = await setup(true);
  if (outcome === '412') todos.tamper(from + 'c.ics', (ics) => ics.replace('SUMMARY:c', 'SUMMARY:remote'));
  if (outcome === 'offline') todos.failWhen = (call) => call === 'PUT c.ics';
  const notice = jest.fn();
  await clearVerified(controller, ['b'], notice);
  await controller.flush();
  expect(todos.calls).toContain('PUT c.ics');
  expect(parseTodo(todos.icsOf('c')!)!.task.parentUid).toBe(outcome === 'success' ? 'a' : 'b');
  if (outcome === 'success') expect(todos.icsOf('b')).toBeUndefined();
  else {
    expect(todos.icsOf('b')).toBeDefined();
    expect(notice).toHaveBeenCalled();
  }
});

test('retry moves a waiting root with its new parent and prunes both together', async () => {
  const { store, controller, current, todos } = await setup();
  const move = jest.spyOn(store, 'moveTask');
  const cleanup = jest.fn();
  todos.failNext = (call) => call === 'MOVE b.ics';
  const run = (batch: ReturnType<typeof planMove>) =>
    moveBatch(batch, store.moveTask.bind(store), cleanup, current);
  const first = await run(planMove(current(), ['a', 'b', 'c'], from, to));
  expect(first.items.map((i) => i.status)).toEqual(['Moved', 'Refused', 'Waiting']);
  controller.dispatch({ type: 'setTasks', tasks: reparent(current(), 'c', 'b', 0) });
  await controller.flush();
  const done = await run(first);
  expect(todos.icsOf('c', to)).toBeDefined();
  expect(done.items.map((i) => i.status)).toEqual(['Moved', 'Moved', 'Moved']);
  expect(move.mock.calls.map((args) => args[1])).toEqual(['a', 'b', 'b']);
  expect(cleanup.mock.calls).toEqual([[['a']], [['b', 'c']]]);
});

test.each([true, false])('recover child after lost MOVE and failed REPORTs (selected %s)', async (selected) => {
  const { store, controller, current, todos } = await setup();
  const cleanup = jest.fn();
  const run = (batch: ReturnType<typeof planMove>) =>
    moveBatch(
      batch,
      store.moveTask.bind(store),
      cleanup,
      current,
      () => store.controllerFor(to).getSnapshot().ui.tasks,
    );
  todos.failNext = (call) => call === 'MOVE b.ics';
  const first = await run(planMove(current(), selected ? ['a', 'b', 'c'] : ['b'], from, to));
  expect(first.items.map((i) => i.status)).toEqual(selected ? ['Moved', 'Refused', 'Waiting'] : ['Refused']);
  controller.dispatch({ type: 'setTasks', tasks: reparent(current(), 'c', 'b', 0) });
  await controller.flush();
  todos.failAfter = (call) => {
    if (call !== 'MOVE c.ics') return false;
    todos.failWhen = (next) => next === 'REPORT';
    return true;
  };
  const partial = await run(first);
  expect(partial.items.some((i) => i.status === 'Partial')).toBe(true);
  expect(todos.icsOf('c', to)).toBeDefined();
  todos.failWhen = undefined;
  const done = await run(partial);
  expect(done.items.map((i) => i.status)).toEqual(first.items.map(() => 'Moved'));
  expect(cleanup).toHaveBeenLastCalledWith(['b', 'c']);
});
