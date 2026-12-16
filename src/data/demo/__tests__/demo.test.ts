import { type Recurrence, type Task, type Weekday, createTodoIcs, SORT_ORDER_STEP, applyFlatMove, flattenVisible, parseTodo } from '../../../model';
import { demoTasks } from '../sampleTasks';
import { TaskListController } from '../../taskListController';
import { createDemoStore, DEMO_LIST, DEMO_LISTS, DEMO_TASKS } from '..';

const NOW = new Date('2026-12-15T12:00:00Z');

async function setup() {
  const store = createDemoStore(NOW);
  const c = new TaskListController(store, DEMO_LIST.url, { now: () => NOW });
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
  // 'reparent' rule (the only one the list uses) turns the gap into a parent.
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
    expect(b.objects.size).toBeGreaterThan(Object.keys(DEMO_TASKS).length);
  });
});

it('seeds four distinct calendars across a local year boundary', async () => {
  const store = createDemoStore(new Date(2027, 0, 1, 12));
  expect(DEMO_LISTS.map(l => l.displayName)).toEqual(['Reminders', 'Groceries', 'Work', 'Home']);
  const lists = await Promise.all(DEMO_LISTS.map(l => store.listTodos(l.url)));
  const ids = lists.flat().map(o => parseTodo(o.ics)!.task.uid);
  expect(new Set(ids).size).toBe(ids.length);
  const [, groceries, work, home] = lists.map(objects => objects.map(o => o.ics).join('\n'));
  expect(groceries).toContain('CATEGORIES:produce');
  expect(work).toContain('RELATED-TO;RELTYPE=PARENT:');
  expect(work).toContain('URL:https://');
  expect(work).toContain('DUE;VALUE=DATE:20261231');
  expect(home).toContain('RRULE:FREQ=WEEKLY');
  expect(home).toContain('FREQ=MONTHLY');
  expect(home).toContain('BYDAY=MO,TU,WE,TH,FR');
  for (const hour of [9, 14, 19]) {
    const utc = new Date(2027, 0, 1, hour).toISOString().replace(/[-:]/g, '').replace('.000', '');
    expect(groceries + work).toContain('DUE:' + utc);
  }
});

it('round-trips every seeded task through the VTODO codec', async () => {
  const now = new Date(2026, 11, 15, 12);
  const timed = (hour: number) => new Date(2026, 11, 15, hour).toISOString();
  const store = createDemoStore(now);
  const resources = (await Promise.all(DEMO_LISTS.map(list => store.listTodos(list.url)))).flat();
  const rule = (raw: string, frequency: 'weekly' | 'monthly', weekdays?: Weekday[]): Recurrence =>
    ({ kind: 'structured', raw, frequency, interval: 1, end: { kind: 'never' }, ...(weekdays && { weekdays }) });
  const expected: Task[] = [
    ...demoTasks(now),
    ...[
      { uid: 'demo-pears', title: 'Pears', due: '2026-12-15', tags: ['produce', 'snacks'] },
      { uid: 'demo-basil', title: 'Fresh basil', due: timed(19), tags: ['produce'] },
      { uid: 'demo-pasta', title: 'Spaghetti', completed: true, tags: ['pantry'] },
      { uid: 'demo-launch', title: 'Prepare launch', due: timed(14), notes: 'Share **draft** with the team',
        url: 'https://example.org/launch' },
      { uid: 'demo-slides', title: 'Review slides', due: timed(9), parentUid: 'demo-launch',
        url: 'https://example.org/slides' },
      { uid: 'demo-copy', title: 'Proofread announcement', due: '2026-12-14', parentUid: 'demo-launch' },
      { uid: 'demo-expenses', title: 'Submit expenses', due: '2026-12-13' },
      { uid: 'demo-plants', title: 'Water plants', start: '2026-12-14', due: '2026-12-15',
        recurrence: rule('FREQ=WEEKLY', 'weekly') },
      { uid: 'demo-filter', title: 'Replace water filter', start: '2026-12-19', due: '2026-12-20',
        recurrence: rule('FREQ=MONTHLY', 'monthly') },
      { uid: 'demo-lunch', title: 'Pack lunch', start: '2026-12-14', due: '2026-12-15',
        recurrence: rule('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', 'weekly', ['MO', 'TU', 'WE', 'TH', 'FR']) },
    ].map((task, i) => ({ completed: false, tags: [], sortOrder: (i + 1) * SORT_ORDER_STEP, ...task })),
  ];
  const parsed = resources.map(({ ics }) => parseTodo(ics)!.task);
  const fields = ({ uid, title, due, start, completed, parentUid, sortOrder, notes, tags, url, recurrence }: Task) =>
    ({ uid, title, due, start, completed, parentUid, sortOrder, notes, tags, url, recurrence });
  expect(parsed.map(fields)).toEqual(expected.map(fields));
  // CREATED and LAST-MODIFIED are read-only and stamped afresh by createTodoIcs.
  const editable = ({ createdAt: _created, modifiedAt: _modified, ...task }: Task) => task;
  for (const task of parsed) {
    expect(editable(parseTodo(createTodoIcs(task, now))!.task)).toEqual(editable(task));
  }
});

it('timestamps every demo VTODO in UTC at whole-second precision', async () => {
  const store = createDemoStore(new Date('2026-12-15T12:00:00.123Z'));
  for (const list of DEMO_LISTS) {
    for (const { ics } of await store.listTodos(list.url)) {
      const created = /^CREATED:(\d{8}T\d{6}Z)$/m.exec(ics)?.[1];
      const modified = /^LAST-MODIFIED:(\d{8}T\d{6}Z)$/m.exec(ics)?.[1];
      expect(created).toBeDefined();
      expect(modified).toBeDefined();
      expect(created! <= modified! && modified! <= '20261215T120000Z').toBe(true);
    }
  }
});
