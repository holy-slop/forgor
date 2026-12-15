import { SORT_ORDER_STEP, type Task } from '../../model';
import type { TaskListInfo } from '../caldav';

/** The demo's one task list (sample data; `createDemoStore` seeds it). */
export const DEMO_LIST: TaskListInfo = {
  readOnly: false,
  url: 'memory://demo/tasks/',
  displayName: 'Demo',
  color: '#FF9500',
};

/** Stable uids so UI tests can address rows by testID (check-<uid>, title-<uid>). */
export const DEMO_TASKS = {
  planTrip: 'demo-plan-trip',
  bookHotel: 'demo-book-hotel',
  comparePrices: 'demo-compare-prices',
  packBags: 'demo-pack-bags',
  payRent: 'demo-pay-rent',
  groceries: 'demo-groceries',
  callDentist: 'demo-call-dentist',
  oldTask: 'demo-old-task',
} as const;

/** All-day DUE for a local calendar day (not the UTC day of the instant). */
function isoDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function demoTasks(now: Date): Task[] {
  const day = 24 * 60 * 60 * 1000;
  const inDays = (n: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + n);
  const t = DEMO_TASKS;
  const base = () => ({ completed: false, tags: [] });
  const order = (i: number) => (i + 1) * SORT_ORDER_STEP;
  return [
    { ...base(), uid: t.planTrip, title: 'Plan trip', sortOrder: order(0) },
    { ...base(), uid: t.bookHotel, parentUid: t.planTrip, title: 'Book hotel', sortOrder: order(0) },
    { ...base(), uid: t.comparePrices, parentUid: t.bookHotel, title: 'Compare prices', sortOrder: order(0) },
    { ...base(), uid: t.packBags, parentUid: t.planTrip, title: 'Pack bags', sortOrder: order(1) },
    {
      ...base(),
      uid: t.payRent,
      title: 'Pay rent',
      due: isoDate(inDays(1)),
      sortOrder: order(1),
    },
    { ...base(), uid: t.groceries, title: 'Groceries', notes: 'Milk\nEggs\nBread', sortOrder: order(2) },
    { ...base(), uid: t.callDentist, title: 'Call dentist', due: isoDate(inDays(3)), sortOrder: order(3) },
    {
      ...base(),
      uid: t.oldTask,
      title: 'Old task',
      completed: true,
      completedAt: new Date(now.getTime() - day).toISOString(),
      sortOrder: order(4),
    },
  ];
}
