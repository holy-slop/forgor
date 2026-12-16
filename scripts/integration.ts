/**
 * Manual integration run against the real "Spike Test" list (never any other list):
 * create -> reorder -> edit -> indent -> complete -> conflict (412) -> delete, each checked with a fresh
 * REPORT through a second, independent controller. Uses the same TaskListController + codec as the
 * app. Every task it creates is titled "[it <run id>] ..." and is deleted at the end (also on failure).
 * All writes go through scripts/lib/testScope.ts, which refuses anything outside "Spike Test" lists.
 *
 *   npm run nc:integration
 */
import { applyFlatMove, childrenOf, createTodoIcs, flattenVisible, parseTodo, selectionDue, updateTask, updateTodoIcs, type Recurrence, type Task } from '../src/model';
import { changedNames } from '../src/model/__tests__/icsDiff';
import { redact } from '../src/data/account';
import { createCalDav } from '../src/data/caldav';
import { HttpError } from '../src/data/errors';
import { TaskListController } from '../src/data/taskListController';
import { loadAccount } from './lib/localConfig';
import { findTestList, testScopedStore } from './lib/testScope';

const account = loadAccount();
const caldav = createCalDav(account);
const dav = testScopedStore(caldav.todos, () => caldav.lists.listTaskLists());
const runId = Date.now().toString(36);
const prefix = `[it ${runId}]`;
const results: { step: string; ok: boolean; detail: string }[] = [];
const events: string[] = [];

function check(step: string, ok: boolean, detail = '') {
  results.push({ step, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${step}${detail ? `  (${detail})` : ''}`);
}

async function fresh(listUrl: string): Promise<{ tasks: Record<string, Task>; c: TaskListController }> {
  const c = new TaskListController(dav, listUrl, { readOnly: true });
  await c.refresh();
  return { tasks: c.getSnapshot().ui.tasks as Record<string, Task>, c };
}

async function main() {
  const test = findTestList(await caldav.lists.listTaskLists());
  if (!test) throw new Error('The "Spike Test" list does not exist: run `npm run nc:setup -- --create`');
  const listUrl = test.url;

  const app = new TaskListController(dav, listUrl, { log: (m) => events.push(m) });
  await app.refresh();

  // 1. create a parent and a second top-level task (Return-style: empty row first, then a title)
  app.dispatch({ type: 'addAtEnd' });
  const parentUid = app.getSnapshot().ui.editingUid!;
  app.dispatch({ type: 'submitEdit', uid: parentUid, title: `${prefix} parent` });
  const childUid = app.getSnapshot().ui.editingUid!; // Return created the next row
  app.dispatch({ type: 'blurEdit', uid: childUid, title: `${prefix} child` });
  await app.flush();
  let f = await fresh(listUrl);
  check('create: both tasks exist on the server', !!f.tasks[parentUid] && !!f.tasks[childUid]);
  check('create: both are top level', !f.tasks[parentUid]?.parentUid && !f.tasks[childUid]?.parentUid);
  const etagEvents = events.filter((e) => e.includes('no ETag')).length;
  check('create: PUT responses carried an ETag', etagEvents === 0, `${etagEvents} refetches`);

  // 1b. reorder like the list's onMove: add a third task, drag it above the parent
  app.dispatch({ type: 'addAtEnd' });
  const thirdUid = app.getSnapshot().ui.editingUid!;
  app.dispatch({ type: 'blurEdit', uid: thirdUid, title: `${prefix} third` });
  await app.flush();
  const ui = app.getSnapshot().ui;
  const rows = flattenVisible(ui.tasks, { collapsed: ui.collapsed, showCompleted: ui.showCompleted });
  const from = rows.findIndex((r) => r.uid === thirdUid);
  const to = rows.findIndex((r) => r.uid === parentUid);
  app.dispatch({ type: 'setTasks', tasks: applyFlatMove(ui.tasks, rows, from, to, 'sameParent') });
  await app.flush();
  f = await fresh(listUrl);
  const ours = (tasks: Record<string, Task>) =>
    childrenOf(tasks, undefined)
      .filter((t) => t.title.startsWith(prefix))
      .map((t) => t.title.slice(prefix.length + 1));
  check('reorder: server order is third, parent, child', ours(f.tasks).join(',') === 'third,parent,child', ours(f.tasks).join(','));
  const thirdRaw = (await dav.getTodo(f.c.serverEntry(thirdUid)!.url))!.ics;
  check('reorder: X-APPLE-SORT-ORDER written', /^X-APPLE-SORT-ORDER:-?\d+\r?$/m.test(thirdRaw), thirdRaw.match(/^X-APPLE-SORT-ORDER:.*$/m)?.[0] ?? 'missing');
  app.dispatch({ type: 'delete', uid: thirdUid });
  await app.flush();

  // 2. edit the title: only SUMMARY (+ timestamps) may change in the stored resource
  const before = (await dav.getTodo(f.c.serverEntry(childUid)!.url))!;
  app.dispatch({ type: 'rename', uid: childUid, title: `${prefix} child, edited` });
  await app.flush();
  const after = (await dav.getTodo(before.url))!;
  const names = changedNames(before.ics, after.ics);
  check('edit: title is on the server', parseTodo(after.ics)!.task.title === `${prefix} child, edited`);
  // DTSTAMP/LAST-MODIFIED have second precision: within the same second they can stay equal.
  check(
    'edit: only SUMMARY (+ LAST-MODIFIED, DTSTAMP) changed',
    names.includes('SUMMARY') && names.every((n) => ['DTSTAMP', 'LAST-MODIFIED', 'SUMMARY'].includes(n)),
    names.join(' ')
  );
  check('edit: ETag changed', before.etag !== after.etag);

  // 3. indent the child under the parent
  app.dispatch({ type: 'indent', uid: childUid });
  await app.flush();
  f = await fresh(listUrl);
  const raw = (await dav.getTodo(f.c.serverEntry(childUid)!.url))!.ics;
  check('indent: child.parentUid is the parent', f.tasks[childUid]?.parentUid === parentUid);
  check('indent: written as RELATED-TO;RELTYPE=PARENT', raw.includes(`RELATED-TO;RELTYPE=PARENT:${parentUid}`));

  // 4. complete the parent: cascades to the child (like the web)
  app.dispatch({ type: 'setCompleted', uid: parentUid, completed: true, nowIso: new Date().toISOString() });
  await app.flush();
  f = await fresh(listUrl);
  check('complete: parent and child are completed', !!f.tasks[parentUid]?.completed && !!f.tasks[childUid]?.completed);
  const parentRaw = (await dav.getTodo(f.c.serverEntry(parentUid)!.url))!.ics;
  check(
    'complete: COMPLETED + PERCENT-COMPLETE:100 + STATUS:COMPLETED',
    /^COMPLETED:/m.test(parentRaw) && parentRaw.includes('PERCENT-COMPLETE:100') && parentRaw.includes('STATUS:COMPLETED')
  );

  // 5. conflict: change the parent behind the app's back, then edit it in the app -> 412 -> server wins
  const entry = f.c.serverEntry(parentUid)!;
  const elsewhere = entry.ics.replace(/^SUMMARY:.*$/m, `SUMMARY:${prefix} parent, edited elsewhere`);
  await dav.updateTodo(entry, elsewhere);
  app.dispatch({ type: 'rename', uid: parentUid, title: `${prefix} parent, edited in app` });
  await app.flush();
  const snap = app.getSnapshot();
  check('conflict: app shows the server version', snap.ui.tasks[parentUid]?.title === `${prefix} parent, edited elsewhere`);
  check('conflict: user sees a notice', /changed on the server/.test(snap.notice ?? ''), snap.notice ?? 'none');
  f = await fresh(listUrl);
  check('conflict: server kept the other edit', f.tasks[parentUid]?.title === `${prefix} parent, edited elsewhere`);

  // 6. delete the parent: the child goes too
  app.dispatch({ type: 'delete', uid: parentUid });
  await app.flush();
  f = await fresh(listUrl);
  check('delete: parent and child are gone', !f.tasks[parentUid] && !f.tasks[childUid]);
  check('no write errors', !app.getSnapshot().error, app.getSnapshot().error ?? '');

  await v1Codec(app, listUrl);
  check('v1: no write errors', !app.getSnapshot().error, app.getSnapshot().error ?? '');

  await dateTypeParity(listUrl);
}

/** The value type a DTSTART/DUE line carries on the wire (a VALUE=DATE parameter, or a bare 8-digit value). */
function wireType(icsLine: string | undefined): 'DATE' | 'DATE-TIME' | 'missing' {
  if (!icsLine) return 'missing';
  return /;VALUE=DATE(;|:)/.test(icsLine) || /:\d{8}$/.test(icsLine) ? 'DATE' : 'DATE-TIME';
}

/**
 * FX4: DUE and DTSTART keep one value type. First writes the old mixed pair (timed DTSTART + DUE;VALUE=DATE)
 * and records whether the server refuses it, then the pair the app writes now. Both tasks are titled with
 * the run prefix, so cleanup() deletes them even if a step throws. Only "accepted" and "HTTP 415" count as a
 * conclusive answer to the mixed write; a timeout, 5xx or any other status is reported as inconclusive (a failed check).
 */
async function dateTypeParity(listUrl: string) {
  const now = new Date();
  // 2027-07-05 08:00 on the local calendar, so the expected dates below hold in every time zone.
  const seed: Task = { uid: '', title: '', tags: [], completed: false, sortOrder: 0, start: new Date(2027, 6, 5, 8).toISOString() };
  const mixedUid = `it-${runId}-mixed`;
  const fixedUid = `it-${runId}-fixed`;

  // The pre-FX4 output: a timed DTSTART with a DATE due.
  const mixedIcs = createTodoIcs({ ...seed, uid: mixedUid, title: `${prefix} date types mixed` }, now)
    .replace(/^END:VTODO/m, 'DUE;VALUE=DATE:20270720\r\nEND:VTODO');
  const mixedTypes = [wireType(line(mixedIcs, 'DTSTART')[0]), wireType(line(mixedIcs, 'DUE')[0])];
  check('date types: the mixed fixture really is DATE-TIME DTSTART + DATE DUE', mixedTypes.join('+') === 'DATE-TIME+DATE', mixedTypes.join('+'));
  let mixed = 'accepted';
  try {
    await dav.createTodo(listUrl, mixedUid, mixedIcs);
  } catch (err) {
    mixed = err instanceof HttpError ? `HTTP ${err.status}` : 'no HTTP status';
  }
  console.log(`INFO  date types: mixed DTSTART/DUE pair -> ${mixed}`);
  check('date types: the mixed write gave a conclusive answer (accepted or HTTP 415)', mixed === 'accepted' || mixed === 'HTTP 415', mixed === 'accepted' || mixed === 'HTTP 415' ? mixed : `inconclusive: ${mixed}`);

  // What the app writes now for a bulk day move on the same DTSTART-only task.
  const fixedTask = { ...seed, uid: fixedUid, title: `${prefix} date types fixed` };
  const created = createTodoIcs(fixedTask, now);
  const parsed = parseTodo(created)!.task;
  const moved = updateTodoIcs(created, parsed, { ...parsed, due: selectionDue(parsed, '2027-07-20') }, now).ics;
  const types = [wireType(line(moved, 'DTSTART')[0]), wireType(line(moved, 'DUE')[0])];
  check('date types: the app writes a DATE pair', types.join('+') === 'DATE+DATE', types.join('+'));
  await dav.createTodo(listUrl, fixedUid, created);
  const stored = (await fresh(listUrl)).c.serverEntry(fixedUid)!;
  let fixedAccepted = true;
  try {
    await dav.updateTodo(stored, moved);
  } catch (err) {
    fixedAccepted = false;
    check('date types: the server accepts the fixed pair', false, err instanceof HttpError ? `HTTP ${err.status}` : 'error');
  }
  if (fixedAccepted) {
    const back = (await fresh(listUrl)).tasks[fixedUid] as Task | undefined;
    check('date types: the server accepts the fixed pair, read-back matches', back?.start === '2027-07-05' && back?.due === '2027-07-20', `${back?.start ?? 'none'} / ${back?.due ?? 'none'}`);
  }
}

const sameRule = (a?: Recurrence, b?: Recurrence) => {
  const norm = (r?: Recurrence) => JSON.stringify(Object.entries({ ...r, raw: undefined }).sort(([x], [y]) => x.localeCompare(y)));
  return norm(a) === norm(b);
};
const unfold = (ics: string) => ics.replace(/\r?\n[ \t]/g, '');
const line = (ics: string, name: string) => unfold(ics).split(/\r?\n/).filter((l) => new RegExp(`^${name}[;:]`).test(l));

/** v1 codec fields, read back raw and compared with the forms the Tasks web app writes (R3 part C). */
async function v1Codec(app: TaskListController, listUrl: string) {
  const make = async (name: string, patch: Partial<Task>) => {
    app.dispatch({ type: 'addAtEnd' });
    const uid = app.getSnapshot().ui.editingUid!;
    app.dispatch({ type: 'blurEdit', uid, title: `${prefix} v1 ${name}` });
    await app.flush();
    app.dispatch({ type: 'setTasks', tasks: updateTask(app.getSnapshot().ui.tasks, uid, patch) });
    await app.flush();
    const f = await fresh(listUrl);
    const raw = (await dav.getTodo(f.c.serverEntry(uid)!.url))!.ics;
    return { uid, raw, task: f.tasks[uid] as Task };
  };
  const structured = (frequency: 'daily' | 'weekly' | 'monthly' | 'yearly', end: Extract<Recurrence, { kind: 'structured' }>['end'], extra: object = {}) =>
    ({ kind: 'structured', frequency, interval: 1, end, ...extra }) as Recurrence;

  // Dates (July: no DST change near them in the usual zones, so "same wall clock" and "+7 days in UTC" agree).
  const timedDue = '2027-07-05T09:00:00.000Z';
  const timedStart = '2027-07-05T08:00:00.000Z';

  const a = await make('timed', { due: timedDue, start: timedStart });
  check('v1 timed: DUE is UTC Z, no TZID', line(a.raw, 'DUE').join() === 'DUE:20270705T090000Z', line(a.raw, 'DUE').join());
  check('v1 timed: DTSTART is UTC Z', line(a.raw, 'DTSTART').join() === 'DTSTART:20270705T080000Z', line(a.raw, 'DTSTART').join());
  check('v1 timed: no VTIMEZONE added', !/BEGIN:VTIMEZONE/.test(a.raw));
  check('v1 timed: reads back', a.task.due === timedDue && a.task.start === timedStart);

  const b = await make('all-day', { due: '2027-07-06', start: '2027-07-05' });
  check('v1 all-day: DUE;VALUE=DATE', line(b.raw, 'DUE').join() === 'DUE;VALUE=DATE:20270706', line(b.raw, 'DUE').join());
  check('v1 all-day: DTSTART;VALUE=DATE', line(b.raw, 'DTSTART').join() === 'DTSTART;VALUE=DATE:20270705', line(b.raw, 'DTSTART').join());
  check('v1 all-day: reads back', b.task.due === '2027-07-06' && b.task.start === '2027-07-05');

  const tags = ['home', 'one, two', 'errand'];
  const c = await make('tags', { tags, url: 'https://example.com/spike?a=1' });
  const cats = line(c.raw, 'CATEGORIES');
  check('v1 tags: one CATEGORIES property, comma escaped', cats.length === 1 && cats[0] === 'CATEGORIES:home,one\\, two,errand', cats.join(' | '));
  check('v1 tags: read back unchanged', JSON.stringify(c.task.tags) === JSON.stringify(tags), JSON.stringify(c.task.tags));
  check('v1 url: single URL property', line(c.raw, 'URL').join() === 'URL:https://example.com/spike?a=1', line(c.raw, 'URL').join());
  check('v1 url: reads back', c.task.url === 'https://example.com/spike?a=1');
  // Removing tags and URL deletes the properties.
  app.dispatch({ type: 'setTasks', tasks: updateTask(app.getSnapshot().ui.tasks, c.uid, { tags: [], url: undefined }) });
  await app.flush();
  const c2 = (await dav.getTodo((await fresh(listUrl)).c.serverEntry(c.uid)!.url))!.ics;
  check('v1 tags/url: removed again', line(c2, 'CATEGORIES').length === 0 && line(c2, 'URL').length === 0);

  // RRULE presets, timed and all-day, with end-on-date.
  const presets: [string, Recurrence, RegExp, RegExp][] = [
    ['daily', structured('daily', { kind: 'never' }), /^RRULE:FREQ=DAILY$/, /^RRULE:FREQ=DAILY$/],
    ['weekly BYDAY', structured('weekly', { kind: 'never' }, { weekdays: ['MO', 'WE'] }), /^RRULE:FREQ=WEEKLY;BYDAY=MO,WE$/, /^RRULE:FREQ=WEEKLY;BYDAY=MO,WE$/],
    ['every 2 months', structured('monthly', { kind: 'never' }, { interval: 2 }), /^RRULE:FREQ=MONTHLY;INTERVAL=2$/, /^RRULE:FREQ=MONTHLY;INTERVAL=2$/],
    ['yearly COUNT', structured('yearly', { kind: 'after', count: 4 }), /^RRULE:FREQ=YEARLY;COUNT=4$/, /^RRULE:FREQ=YEARLY;COUNT=4$/],
    ['weekly until', structured('weekly', { kind: 'onDate', date: '2027-12-31' }), /^RRULE:FREQ=WEEKLY;UNTIL=\d{8}T\d{6}Z$/, /^RRULE:FREQ=WEEKLY;UNTIL=20271231$/],
  ];
  for (const [name, recurrence, timedRe, dayRe] of presets) {
    const t = await make(`rrule timed ${name}`, { due: timedDue, start: timedStart, recurrence });
    check(`v1 rrule timed ${name}: wire form`, line(t.raw, 'RRULE').length === 1 && timedRe.test(line(t.raw, 'RRULE')[0]), line(t.raw, 'RRULE').join());
    check(`v1 rrule timed ${name}: reads back structured`, t.task.recurrence?.kind === 'structured' && sameRule(t.task.recurrence, recurrence), JSON.stringify(t.task.recurrence));
    const d = await make(`rrule all-day ${name}`, { due: '2027-07-06', recurrence });
    check(`v1 rrule all-day ${name}: wire form`, line(d.raw, 'RRULE').length === 1 && dayRe.test(line(d.raw, 'RRULE')[0]), line(d.raw, 'RRULE').join());
  }

  // Recurring completion advances like the web app (R3 C.2): one PUT on the master, COUNT-1, no STATUS,
  // no COMPLETED/PERCENT-COMPLETE, no RECURRENCE-ID component, DTSTART keeps its span.
  const r = await make('recurring weekly COUNT 3', { due: timedDue, start: timedStart, recurrence: structured('weekly', { kind: 'after', count: 3 }) });
  app.dispatch({ type: 'setCompleted', uid: r.uid, completed: true, nowIso: new Date().toISOString() });
  await app.flush();
  const rf = await fresh(listUrl);
  const rraw = (await dav.getTodo(rf.c.serverEntry(r.uid)!.url))!.ics;
  check('v1 recur: DUE advanced one week (UTC Z)', line(rraw, 'DUE').join() === 'DUE:20270712T090000Z', line(rraw, 'DUE').join());
  check('v1 recur: DTSTART advanced, span kept', line(rraw, 'DTSTART').join() === 'DTSTART:20270712T080000Z', line(rraw, 'DTSTART').join());
  check('v1 recur: COUNT decremented to 2', line(rraw, 'RRULE').join() === 'RRULE:FREQ=WEEKLY;COUNT=2', line(rraw, 'RRULE').join());
  check('v1 recur: no STATUS, COMPLETED, PERCENT-COMPLETE', ['STATUS', 'COMPLETED', 'PERCENT-COMPLETE'].every((n) => line(rraw, n).length === 0));
  check('v1 recur: still one VTODO, no RECURRENCE-ID', (rraw.match(/^BEGIN:VTODO/gm) ?? []).length === 1 && line(rraw, 'RECURRENCE-ID').length === 0);
  check('v1 recur: task is open in the model', rf.tasks[r.uid]?.completed === false);

  const rd = await make('recurring daily all-day', { due: '2027-07-06', recurrence: structured('daily', { kind: 'never' }) });
  app.dispatch({ type: 'setCompleted', uid: rd.uid, completed: true, nowIso: new Date().toISOString() });
  await app.flush();
  const rdraw = (await dav.getTodo((await fresh(listUrl)).c.serverEntry(rd.uid)!.url))!.ics;
  check('v1 recur all-day: DUE;VALUE=DATE advanced one day', line(rdraw, 'DUE').join() === 'DUE;VALUE=DATE:20270707', line(rdraw, 'DUE').join());
  check('v1 recur all-day: open, RRULE kept', line(rdraw, 'STATUS').length === 0 && line(rdraw, 'RRULE').join() === 'RRULE:FREQ=DAILY');

  const last = await make('recurring last occurrence', { due: timedDue, recurrence: structured('daily', { kind: 'after', count: 1 }) });
  app.dispatch({ type: 'setCompleted', uid: last.uid, completed: true, nowIso: new Date().toISOString() });
  await app.flush();
  const lraw = (await dav.getTodo((await fresh(listUrl)).c.serverEntry(last.uid)!.url))!.ics;
  check('v1 recur COUNT=1: completed like a one-shot, DUE and RRULE untouched',
    line(lraw, 'STATUS').join() === 'STATUS:COMPLETED' && line(lraw, 'PERCENT-COMPLETE').join() === 'PERCENT-COMPLETE:100' &&
      line(lraw, 'COMPLETED').length === 1 && line(lraw, 'DUE').join() === 'DUE:20270705T090000Z' && line(lraw, 'RRULE').join() === 'RRULE:FREQ=DAILY;COUNT=1',
    [line(lraw, 'STATUS'), line(lraw, 'DUE'), line(lraw, 'RRULE')].join(' | '));

  const ended = await make('recurring UNTIL passed', { due: '2027-07-06', recurrence: structured('daily', { kind: 'onDate', date: '2027-07-06' }) });
  app.dispatch({ type: 'setCompleted', uid: ended.uid, completed: true, nowIso: new Date().toISOString() });
  await app.flush();
  const eraw = (await dav.getTodo((await fresh(listUrl)).c.serverEntry(ended.uid)!.url))!.ics;
  check('v1 recur UNTIL reached: master completed (Forgor fixes the web defect)', line(eraw, 'STATUS').join() === 'STATUS:COMPLETED' && line(eraw, 'COMPLETED').length === 1, line(eraw, 'STATUS').join());

  // Un-completing a plain completed task (R3 C.2): COMPLETED and PERCENT-COMPLETE removed, STATUS:NEEDS-ACTION.
  app.dispatch({ type: 'setCompleted', uid: last.uid, completed: false, nowIso: new Date().toISOString() });
  await app.flush();
  const uraw = (await dav.getTodo((await fresh(listUrl)).c.serverEntry(last.uid)!.url))!.ics;
  check('v1 un-complete: STATUS:NEEDS-ACTION, no COMPLETED/PERCENT-COMPLETE',
    line(uraw, 'STATUS').join() === 'STATUS:NEEDS-ACTION' && line(uraw, 'COMPLETED').length === 0 && line(uraw, 'PERCENT-COMPLETE').length === 0);

  // Foreign data survives: PRIORITY, an unknown X- property and a RECURRENCE-ID exception written by another client.
  const f0 = await fresh(listUrl);
  const entry = f0.c.serverEntry(a.uid)!;
  const foreign = entry.ics.replace(/^END:VTODO/m, 'PRIORITY:3\r\nX-FORGOR-IT-UNKNOWN:keep;me\r\nEND:VTODO');
  await dav.updateTodo(entry, foreign);
  const app2 = new TaskListController(dav, listUrl);
  await app2.refresh();
  app2.dispatch({ type: 'rename', uid: a.uid, title: `${prefix} v1 timed, renamed` });
  await app2.flush();
  const fraw = (await dav.getTodo((await fresh(listUrl)).c.serverEntry(a.uid)!.url))!.ics;
  check('v1 foreign: PRIORITY and unknown X- property survive an edit', line(fraw, 'PRIORITY').join() === 'PRIORITY:3' && line(fraw, 'X-FORGOR-IT-UNKNOWN').join() === 'X-FORGOR-IT-UNKNOWN:keep;me');
  check('v1 foreign: timed dates untouched by the edit', line(fraw, 'DUE').join() === 'DUE:20270705T090000Z' && line(fraw, 'DTSTART').join() === 'DTSTART:20270705T080000Z');
}

/** Deletes every "[it <runId>]" task in the test list, attempting each one. Returns how many could not be removed. */
async function cleanup(): Promise<number> {
  const test = findTestList(await caldav.lists.listTaskLists());
  if (!test) return 0;
  let failed = 0;
  for (const obj of await dav.listTodos(test.url)) {
    if (!parseTodo(obj.ics)?.task.title.startsWith(prefix)) continue;
    try {
      await dav.deleteTodo(obj);
    } catch {
      failed++; // never print the error: it can carry the object URL
    }
  }
  return failed;
}

main()
  .catch((err: unknown) => {
    check('run', false, redact(err instanceof Error ? err.message : String(err), account));
  })
  .finally(async () => {
    const left = await cleanup().catch(() => -1);
    check('cleanup: every run-owned task was deleted', left === 0, left < 0 ? 'the list could not be read' : `${left} not deleted`);
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\n${results.length - failed}/${results.length} checks passed. Sync events: ${events.join(' | ')}`);
    process.exit(failed ? 1 : 0);
  });
