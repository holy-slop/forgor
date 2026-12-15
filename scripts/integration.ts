/**
 * Manual integration run against the real "Spike Test" list (never any other list):
 * create -> reorder -> edit -> indent -> complete -> conflict (412) -> delete, each checked with a fresh
 * REPORT through a second, independent controller. Uses the same TaskListController + codec as the
 * app. Every task it creates is titled "[it <run id>] ..." and is deleted at the end (also on failure).
 * All writes go through scripts/lib/testScope.ts, which refuses anything outside "Spike Test" lists.
 *
 *   npm run nc:integration
 */
import { applyFlatMove, childrenOf, flattenVisible, parseTodo, type Task } from '../src/model';
import { changedNames } from '../src/model/__tests__/icsDiff';
import { redact } from '../src/data/account';
import { createCalDav } from '../src/data/caldav';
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

const byTitle = (tasks: Record<string, Task>, title: string) => Object.values(tasks).find((t) => t.title === title);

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
}

async function cleanup() {
  // Remove anything this run left behind (only "[it <runId>]" tasks in the test list).
  const test = findTestList(await caldav.lists.listTaskLists());
  if (!test) return;
  for (const obj of await dav.listTodos(test.url)) {
    const t = parseTodo(obj.ics)?.task;
    if (t?.title.startsWith(prefix)) await dav.deleteTodo(obj);
  }
}

main()
  .catch((err: unknown) => {
    check('run', false, redact(err instanceof Error ? err.message : String(err), account));
  })
  .finally(async () => {
    await cleanup().catch(() => {});
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\n${results.length - failed}/${results.length} checks passed. Sync events: ${events.join(' | ')}`);
    process.exit(failed ? 1 : 0);
  });
