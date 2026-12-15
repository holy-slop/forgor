import { flattenVisible, parseTodo } from '../../model';
import { createDemoStore, DEMO_LIST, DEMO_TASKS } from '../demo';
import { TaskListController } from '../taskListController';

const NOW = new Date('2026-12-15T12:00:00Z');

async function setup() {
  const store = createDemoStore(NOW);
  const c = new TaskListController(store, DEMO_LIST.url, { readOnly: false, now: () => NOW });
  await c.refresh();
  return { store, c };
}

const rows = (c: TaskListController, showCompleted: boolean) =>
  flattenVisible(c.getSnapshot().ui.tasks, { collapsed: new Set(), showCompleted }).map(
    (r) => `${'  '.repeat(r.depth)}${r.task.title}`
  );

describe('demo mode', () => {
  it('seeds a nested list through the real codec and controller', async () => {
    const { c } = await setup();
    expect(rows(c, true)).toEqual([
      'Plan trip',
      '  Book hotel',
      '    Compare prices',
      '  Pack bags',
      'Pay rent',
      'Groceries',
      'Call dentist',
      'Old task',
    ]);
    expect(rows(c, false)).not.toContain('Old task');
  });

  it('keeps edits in memory with the same ETag rules as the server', async () => {
    const { store, c } = await setup();
    c.dispatch({ type: 'setCompleted', uid: DEMO_TASKS.groceries, completed: true, nowIso: NOW.toISOString() });
    await c.flush();
    expect(store.calls).toContain(`PUT ${DEMO_TASKS.groceries}.ics`);
    expect(parseTodo(store.icsOf(DEMO_TASKS.groceries)!)!.task.completed).toBe(true);
    expect(c.getSnapshot().notice).toBeUndefined();
  });

  it('gives every demo session its own data', () => {
    const a = createDemoStore(NOW);
    const b = createDemoStore(NOW);
    a.objects.clear();
    expect(b.objects.size).toBe(Object.keys(DEMO_TASKS).length);
  });
});
