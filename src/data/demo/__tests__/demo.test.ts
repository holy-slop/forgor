import { type Recurrence, type Task, type Weekday, createTodoIcs, SORT_ORDER_STEP, parseTodo } from '../../../model';
import { demoTasks } from '../sampleTasks';
import { createDemoStore, DEMO_LISTS, DEMO_TASKS } from '..';

const NOW = new Date('2026-12-15T12:00:00Z');

describe('demo mode', () => {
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
