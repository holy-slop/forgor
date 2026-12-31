import { SORT_ORDER_STEP, type Task } from '../../model';
import type { TaskListInfo } from '../caldav';

/** First list keeps the smoke test hierarchy. */
export const DEMO_LIST: TaskListInfo = {
  readOnly: false,
  order: 0,
  url: 'memory://demo/tasks/',
  displayName: 'Reminders',
  color: '#007AFF',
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

export const GROCERIES = { ...DEMO_LIST, displayName: 'Groceries', url: 'memory://demo/groceries/', color: '#34C759' };
export const WORK = { ...DEMO_LIST, displayName: 'Work', url: 'memory://demo/work/', color: '#FF9500' };
export const HOME = { ...DEMO_LIST, displayName: 'Home', url: 'memory://demo/home/', color: '#AF52DE' };
export const DEMO_LISTS: TaskListInfo[] = [DEMO_LIST, GROCERIES, WORK, HOME];

/** Literal iCalendar properties (tags, URL, repeat rules) written the way other clients write them. */
export function seedExtras(now: Date, seed: (name: string, ics: string, collectionUrl: string) => void) {
  const local = (days: number, hour = 12) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour);
  const utc = (date: Date) => date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const date = (days: number) => isoDate(local(days)).replace(/-/g, '');
  const stamp = utc(now);
  const created = utc(local(-3));
  let order = 0;
  function add(list: TaskListInfo, id: string, title: string, ...fields: string[]) {
    const uid = 'demo-' + id;
    seed(uid, [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Forgor//Demo//EN', 'BEGIN:VTODO',
      'UID:' + uid, 'SUMMARY:' + title,
      'CREATED:' + created, 'LAST-MODIFIED:' + stamp, 'DTSTAMP:' + stamp,
      'X-APPLE-SORT-ORDER:' + (++order * SORT_ORDER_STEP),
      ...fields, 'END:VTODO', 'END:VCALENDAR', '',
    ].join('\r\n'), list.url);
  }

  add(GROCERIES, 'pears', 'Pears', 'CATEGORIES:produce,snacks', 'DUE;VALUE=DATE:' + date(0));
  add(GROCERIES, 'basil', 'Fresh basil', 'CATEGORIES:produce', 'DUE:' + utc(local(0, 19)));
  add(GROCERIES, 'pasta', 'Spaghetti', 'CATEGORIES:pantry', 'STATUS:COMPLETED', 'PERCENT-COMPLETE:100', 'COMPLETED:' + stamp);

  add(WORK, 'launch', 'Prepare launch', 'DESCRIPTION:Share **draft** with the team',
    'URL:https://example.org/launch', 'DUE:' + utc(local(0, 14)));
  add(WORK, 'slides', 'Review slides', 'RELATED-TO;RELTYPE=PARENT:demo-launch',
    'URL:https://example.org/slides', 'DUE:' + utc(local(0, 9)));
  add(WORK, 'copy', 'Proofread announcement', 'RELATED-TO;RELTYPE=PARENT:demo-launch',
    'DUE;VALUE=DATE:' + date(-1));
  add(WORK, 'expenses', 'Submit expenses', 'DUE;VALUE=DATE:' + date(-2));

  const weekday = now.getDay();
  function repeat(id: string, title: string, offset: number, rule: string) {
    add(HOME, id, title, 'DTSTART;VALUE=DATE:' + date(offset - 1),
      'DUE;VALUE=DATE:' + date(offset), 'RRULE:FREQ=' + rule);
  }
  repeat('plants', 'Water plants', 0, 'WEEKLY');
  repeat('filter', 'Replace water filter', 5, 'MONTHLY');
  repeat('lunch', 'Pack lunch', [2, 1, 0, 0, 0, 0, 3][weekday], 'WEEKLY;BYDAY=MO,TU,WE,TH,FR');
}

/** A calendar event on `now`'s day, as a calendar app stores it in a list that takes both. */
export function demoEvent(uid: string, now: Date): string {
  const stamp = now.toISOString().replace(/[-:]|\.\d+/g, '');
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Forgor//Demo//EN', 'BEGIN:VEVENT', `UID:${uid}`, `DTSTAMP:${stamp}`,
    `DTSTART:${stamp}`, 'SUMMARY:Team lunch', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
}
