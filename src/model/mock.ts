import { SORT_ORDER_STEP, type Task, type TaskMap } from './types';

/** mulberry32: tiny deterministic PRNG (no Math.random in mock data). */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const VERBS = ['Buy', 'Call', 'Email', 'Fix', 'Book', 'Review', 'Plan', 'Order', 'Clean', 'Write',
  'Pay', 'Schedule', 'Return', 'Pick up', 'Update', 'Cancel', 'Renew', 'Check', 'Send', 'Print'];
const OBJECTS = ['groceries', 'the plumber', 'Anna', 'bike tyre', 'flights to Lisbon', 'pull request',
  'team offsite', 'printer ink', 'the garage', 'thank-you notes', 'electricity bill', 'dentist appointment',
  'library books', 'parcel', 'CV', 'gym membership', 'car insurance', 'tax documents', 'invoice #142',
  'photos', 'birthday gift', 'heating filter', 'project roadmap', 'meeting notes', 'passport photos'];
const NOTES = ['Ask about the weekend rate', 'Receipt is in the drawer', 'Before 5 pm',
  'Use the blue folder', 'Check the shared drive first', 'Bring ID'];

const BASE_DAY = Date.UTC(2026, 11, 15); // 2026-12-15, fixed so output is deterministic

/**
 * Deterministic list of `count` tasks with mixed depth 0..3 (about 50/30/15/5 %),
 * ~20 % completed (children of completed parents are completed too), some due/notes/flags.
 */
export function generateMockTasks(count: number, seed = 42): TaskMap {
  const rnd = prng(seed);
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)];
  const tasks: Record<string, Task> = {};
  // Most recent task at each depth (a new task at depth d hangs under lastAt[d - 1]).
  const lastAt: (Task | undefined)[] = [];
  const childCount = new Map<string | undefined, number>();

  for (let i = 0; i < count; i++) {
    const r = rnd();
    let depth = r < 0.5 ? 0 : r < 0.8 ? 1 : r < 0.95 ? 2 : 3;
    while (depth > 0 && !lastAt[depth - 1]) depth--;
    const parent = depth > 0 ? lastAt[depth - 1] : undefined;
    const n = (childCount.get(parent?.uid) ?? 0) + 1;
    childCount.set(parent?.uid, n);

    const completed = parent?.completed === true || rnd() < 0.2;
    const task: Task = {
      uid: `m${seed}-${i}`,
      title: `${pick(VERBS)} ${pick(OBJECTS)}`,
      completed,
      priority: rnd() < 0.1 ? 1 : rnd() < 0.05 ? 5 : 0,
      sortOrder: n * SORT_ORDER_STEP,
    };
    if (parent) task.parentUid = parent.uid;
    if (completed) task.completedAt = new Date(BASE_DAY - Math.floor(rnd() * 10) * 86400000).toISOString();
    if (rnd() < 0.25) task.due = new Date(BASE_DAY + Math.floor(rnd() * 28 - 14) * 86400000).toISOString().slice(0, 10);
    if (rnd() < 0.15) task.notes = pick(NOTES);

    tasks[task.uid] = task;
    lastAt[depth] = task;
    lastAt.length = depth + 1;
  }
  return tasks;
}

/** Small hand-written list for screenshots and UI flows (stable, readable uids). */
export function sampleTasks(): TaskMap {
  const S = SORT_ORDER_STEP;
  const list: Task[] = [
    { uid: 'trip', title: 'Plan weekend trip', completed: false, priority: 0, sortOrder: 1 * S },
    { uid: 'trip-hotel', parentUid: 'trip', title: 'Book hotel', completed: false, priority: 0, sortOrder: 1 * S },
    { uid: 'trip-hotel-compare', parentUid: 'trip-hotel', title: 'Compare prices', completed: false, priority: 0, sortOrder: 1 * S },
    { uid: 'trip-hotel-compare-policy', parentUid: 'trip-hotel-compare', title: 'Check cancellation policy', completed: false, priority: 0, sortOrder: 1 * S },
    { uid: 'trip-hotel-reserve', parentUid: 'trip-hotel', title: 'Reserve room', completed: false, priority: 0, sortOrder: 2 * S },
    { uid: 'trip-pack', parentUid: 'trip', title: 'Pack bags', completed: false, priority: 0, sortOrder: 2 * S, due: '2026-12-18' },
    { uid: 'groceries', title: 'Buy groceries', completed: false, priority: 1, sortOrder: 2 * S },
    { uid: 'groceries-milk', parentUid: 'groceries', title: 'Milk', completed: false, priority: 0, sortOrder: 1 * S },
    { uid: 'groceries-bread', parentUid: 'groceries', title: 'Bread', completed: true, completedAt: '2026-12-14T09:00:00.000Z', priority: 0, sortOrder: 2 * S },
    { uid: 'groceries-coffee', parentUid: 'groceries', title: 'Coffee beans', completed: false, priority: 0, sortOrder: 3 * S },
    { uid: 'dentist', title: 'Call the dentist', notes: 'Ask about Tuesday afternoon', completed: false, priority: 0, sortOrder: 3 * S },
    { uid: 'passport', title: 'Renew passport', completed: false, priority: 0, sortOrder: 4 * S, due: '2026-12-16' },
    { uid: 'plants', title: 'Water the plants', completed: true, completedAt: '2026-12-14T18:00:00.000Z', priority: 0, sortOrder: 5 * S },
  ];
  return Object.fromEntries(list.map((t) => [t.uid, t]));
}
