import { applyFlatMove, flattenVisible, parseTodo } from '../../model';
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

  // The UI's onMove path: SwiftUI reports (source row, gap) over the visible rows; the
  // Spike 1 rule ("Drop Can Reparent", on by default) turns the gap into a parent.
  const drag = async (c: TaskListController, source: number, gap: number) => {
    const ui = c.getSnapshot().ui;
    const visible = flattenVisible(ui.tasks, { collapsed: new Set(), showCompleted: false });
    c.dispatch({ type: 'setTasks', tasks: applyFlatMove(ui.tasks, visible, source, gap, 'reparent') });
    await c.flush();
  };
  const parentOf = (store: ReturnType<typeof createDemoStore>, uid: string) =>
    parseTodo(store.icsOf(uid)!)!.task.parentUid;

  it('nests by drag: a drop between a parent and its first child', async () => {
    const { store, c } = await setup();
    await drag(c, 6, 1); // Call dentist -> gap Plan trip | Book hotel
    expect(rows(c, false).slice(0, 2)).toEqual(['Plan trip', '  Call dentist']);
    expect(parentOf(store, DEMO_TASKS.callDentist)).toBe(DEMO_TASKS.planTrip);
  });

  it('outdents by drag: a drop next to a top-level row', async () => {
    const { store, c } = await setup();
    await drag(c, 3, 5); // Pack bags -> gap Pay rent | Groceries
    expect(rows(c, false)).toContain('Pack bags');
    expect(parentOf(store, DEMO_TASKS.packBags)).toBeUndefined();
  });

  it('cannot nest under a task without subtasks by drag (gap-only onMove)', async () => {
    const { store, c } = await setup();
    await drag(c, 6, 5); // Call dentist -> gap Pay rent | Groceries: a sibling, never a child
    expect(parentOf(store, DEMO_TASKS.callDentist)).toBeUndefined();
  });

  it('gives every demo session its own data', () => {
    const a = createDemoStore(NOW);
    const b = createDemoStore(NOW);
    a.objects.clear();
    expect(b.objects.size).toBe(Object.keys(DEMO_TASKS).length);
  });
});
