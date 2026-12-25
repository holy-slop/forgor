import { AccountStore } from '../../../data/accountStore';
import { MemoryKeyValueStore } from '../../../data/local';
import { MemoryTodoStore } from '../../../data/memoryStore';
import { createTodoIcs, parseTodo, type Task } from '../../../model';
import { clearVerified } from '../clearCompleted';
import { instrument } from '../../../data/__tests__/helpers/caldav';

/** Smart results' Clear Completed on the old controllers: verified against the server (until the engine). */
const from = 'memory://test/a/',
  to = 'memory://test/b/';
async function setup(tree = false) {
  const todos = instrument(new MemoryTodoStore(from, [to]));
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
  return { todos, store, controller };
}

test.each(['412', 'offline', 'success'])('Clear waits for child PUT %s', async (outcome) => {
  const { todos, controller } = await setup(true);
  if (outcome === '412') todos.tamper(from + 'c.ics', (ics) => ics.replace('SUMMARY:c', 'SUMMARY:remote'));
  if (outcome === 'offline') todos.failWhen = (call) => call === 'PUT c.ics';
  const notice = jest.fn();
  const remove = jest.spyOn(controller, 'deleteTasks');
  await clearVerified(controller, ['b'], notice);
  if (outcome === 'success') expect(remove).toHaveBeenCalledWith(['b'], 'clear'); // skips cloud reopens (#24)
  await controller.flush();
  expect(todos.calls).toContain('PUT c.ics');
  // A 412 merges the lift with the remote rename, but Clear still stops: the tasks changed.
  expect(parseTodo(todos.icsOf('c')!)!.task.parentUid).toBe(outcome === 'offline' ? 'b' : 'a');
  if (outcome === '412') expect(parseTodo(todos.icsOf('c')!)!.task.title).toBe('remote');
  if (outcome === 'success') expect(todos.icsOf('b')).toBeUndefined();
  else {
    expect(todos.icsOf('b')).toBeDefined();
    expect(notice).toHaveBeenCalled();
  }
});
