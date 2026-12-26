/**
 * Manual integration run of the sync engine against the real Nextcloud task lists: a `Workspace`
 * over in-memory storage, connected to the Nextcloud lists adapter, syncs a throwaway list named
 * "Spike Test <timestamp>" and the standing list "Spike Test". It creates the throwaway list, a
 * parent with a subtask, checks all-day and timed dates on the wire (another client's due in a
 * named zone too) and reads them again in a second process running in America/New_York, merges a
 * rename with another client's notes edit, records and resolves a same-field conflict, moves the
 * subtask to "Spike Test" and deletes the throwaway list again. Then a device list "Spike Test
 * Relocate <timestamp>" with two tasks moves to Nextcloud and, after another client's edit, back
 * to the device (the location change: pulled, deleted on the server, kept here). A `finally`
 * removes every list of this run and the moved subtask, also on failure (Nextcloud moves a
 * deleted list to its trash bin).
 *
 * Only lists whose server display name starts with "Spike Test" are synced (`includeList`), and
 * every write goes through scripts/lib/testScope.ts: tasks through `testScopedStore`, lists
 * through `testScopedLists` (which deletes only lists this run created). Output is step names and
 * pass/fail only: failures show an error category, never a raw message, a URL or a name.
 *
 *   npm run nc:lists
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { createListsBackend } from '../src/data/backends/nextcloud';
import type { BackendAdapter } from '../src/data/backends/types';
import {
  CalDavClient,
  CalDavCollections,
  CalDavTodoStore,
  withSlash,
  type TaskListInfo,
  type TodoObject,
  type TodoStore,
} from '../src/data/caldav';
import type { ListSync } from '../src/data/engine/types';
import { errorCategory } from '../src/data/errorText';
import { LocalMeta, MemoryKeyValueStore } from '../src/data/local';
import { createList, updateTask } from '../src/data/store/lists';
import { conflictId } from '../src/data/sync/conflicts';
import { MemorySyncStore } from '../src/data/sync/store';
import { Workspace } from '../src/data/workspace';
import { parseTodo, updateTodoIcs, type Task } from '../src/model';
import { loadAccount } from './lib/localConfig';
import {
  findTestList,
  isTestName,
  OutsideTestScopeError,
  TEST_LIST_NAME,
  TEST_PREFIX,
  testScopedLists,
  testScopedStore,
  type TaskListLookup,
} from './lib/testScope';

/** A failed expectation; its message is fixed text written here, safe to print. */
class StepFailure extends Error {}

const results: { step: string; ok: boolean }[] = [];

function check(step: string, ok: boolean, detail = '') {
  results.push({ step, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${step}${detail ? `  (${detail})` : ''}`);
}

/** What a failure may show: our own fixed messages, the guard's refusal, or an error category. */
function safeDetail(error: unknown): string {
  if (error instanceof StepFailure) return error.message;
  if (error instanceof OutsideTestScopeError) return 'refused by the test scope guard';
  return errorCategory(error);
}

function need(condition: unknown, message: string): asserts condition {
  if (!condition) throw new StepFailure(message);
}

const account = loadAccount();
const runId = Date.now().toString(36);
const STAMP = new Date().toISOString().slice(0, 19).replace('T', ' ');
const LIST_NAME = `${TEST_PREFIX} ${STAMP}`;
const RELOCATE_NAME = `${TEST_PREFIX} Relocate ${STAMP}`;
const PARENT = `spike-${runId}-parent`;
const CHILD = `spike-${runId}-child`;
const DAY = `spike-${runId}-day`;
const TIMED = `spike-${runId}-timed`;
const RELOCATE_A = `spike-${runId}-relocate-a`;
const RELOCATE_B = `spike-${runId}-relocate-b`;
const RELOCATE_NOTES = 'Notes from another client before the move';

/** The dates of the two dated tasks: an all-day pair and a timed pair. */
const DATES: Record<string, { due: string; start: string }> = {
  [DAY]: { due: '2027-01-15', start: '2027-01-14' },
  [TIMED]: { due: '2027-01-15T14:30:00.000Z', start: '2027-01-15T09:00:00.000Z' },
};

/** The second read's zone (live-scripts rule 8): this run reads in the process zone, that one here. */
const SECOND_ZONE = 'America/New_York';
const READ_DATES = '--read-dates';
const READ_DATES_ENV = 'NC_LISTS_READ_DATES';

/** The other client's due for TIMED: the same instant, written in a named zone with its VTIMEZONE. */
const ZONED_DUE = 'DUE;TZID=America/Los_Angeles:20270115T063000';
const LOS_ANGELES = [
  'BEGIN:VTIMEZONE', 'TZID:America/Los_Angeles',
  'BEGIN:DAYLIGHT', 'TZOFFSETFROM:-0800', 'TZOFFSETTO:-0700', 'TZNAME:PDT', 'DTSTART:19700308T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU', 'END:DAYLIGHT',
  'BEGIN:STANDARD', 'TZOFFSETFROM:-0700', 'TZOFFSETTO:-0800', 'TZNAME:PST', 'DTSTART:19701101T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU', 'END:STANDARD',
  'END:VTIMEZONE',
];

/** The app's side: the adapter over its own client, guarded. */
const appClient = new CalDavClient(account);
const appLists = new CalDavCollections(appClient);
const lookup: TaskListLookup = () => appLists.listTaskLists();
const guardedLists = testScopedLists(appLists, lookup);
const adapter: BackendAdapter = {
  id: 'nextcloud',
  label: 'Nextcloud',
  lists: createListsBackend({
    lists: guardedLists,
    todos: testScopedStore(new CalDavTodoStore(appClient), lookup),
    includeList: (info) => isTestName(info.serverDisplayName ?? ''),
    home: () => appClient.homeUrl(),
  }),
};

/** Another client (the web app, say): raw CalDAV on its own connection, guarded the same way. */
const otherClient = new CalDavClient(account);
const otherLists = new CalDavCollections(otherClient);
const other: TodoStore = testScopedStore(new CalDavTodoStore(otherClient), () => otherLists.listTaskLists());

/** Categories only (`WorkspaceOptions.log`): safe to print. */
const workspace = new Workspace({
  records: new MemorySyncStore(),
  meta: new LocalMeta(new MemoryKeyValueStore()),
  log: (message) => console.log(`LOG   ${message}`),
});

/** Every server list with exactly that name. */
const serverLists = async (name: string): Promise<TaskListInfo[]> =>
  (await otherLists.listTaskLists()).filter((l) => l.serverDisplayName === name);
const serverList = async (name: string): Promise<TaskListInfo | undefined> => (await serverLists(name))[0];

/** The objects of a server list whose master VTODO has `uid`. */
async function serverObjects(listUrl: string, uid: string): Promise<{ obj: TodoObject; task: Task }[]> {
  const out: { obj: TodoObject; task: Task }[] = [];
  for (const obj of await other.listTodos(listUrl)) {
    let task: Task | undefined;
    try {
      task = parseTodo(obj.ics)?.task;
    } catch {
      continue;
    }
    if (task?.uid === uid) out.push({ obj, task });
  }
  return out;
}

async function serverTask(listUrl: string, uid: string): Promise<{ obj: TodoObject; task: Task }> {
  const found = await serverObjects(listUrl, uid);
  need(found.length === 1, `expected one object with the uid, found ${found.length}`);
  return found[0];
}

/** The ICS with folded lines joined, for line checks. */
const unfold = (ics: string) => ics.replace(/\r?\n[ \t]/g, '');
const hasLine = (ics: string, line: string) => unfold(ics).split(/\r?\n/).includes(line);

/** Another client sets fields of a task on the server, onto its stored ICS. */
async function otherEdit(listUrl: string, uid: string, patch: Partial<Task>): Promise<void> {
  const { obj, task } = await serverTask(listUrl, uid);
  await other.updateTodo(obj, updateTodoIcs(obj.ics, task, { ...task, ...patch }).ics);
}

const tables = () => workspace.store.getState().tables;
const listRows = () => [...tables().lists].filter(([, row]) => !row.sync?.deleted);
const remoteOf = (listId: string) => (tables().lists.get(listId)?.sync as ListSync | undefined)?.remote?.href;
const noConflicts = () => workspace.conflicts.getSnapshot().conflicts.length === 0;
const localListId = (name: string) => listRows().find(([, row]) => row.data.name === name)?.[0];
const rename = (listId: string, uid: string, title: string) =>
  workspace.store.transact((tx) => void updateTask(tx, listId, uid, { title }));

let failed = false;

async function step(name: string, run: () => Promise<void>): Promise<void> {
  if (failed) return;
  try {
    await run();
    check(name, true);
  } catch (error) {
    failed = true;
    check(name, false, safeDetail(error));
  }
}

async function main() {
  await workspace.start();
  let listId = '';
  let listUrl = '';
  try {
    await step('1. connect: only "Spike Test…" lists are pulled', async () => {
      await workspace.connect(adapter);
      await workspace.sync();
      const rows = listRows();
      need(rows.length > 0, 'no list was pulled');
      need(rows.every(([, row]) => isTestName(row.data.name)), 'a list outside the test scope was pulled');
      need(rows.every(([, row]) => row.sync?.backend === 'nextcloud'), 'a pulled list is not synced');
    });

    await step('2. create: the throwaway list reaches the server', async () => {
      listId = workspace.createList({ name: LIST_NAME, color: '#FF9500' });
      await workspace.sync();
      const info = await serverList(LIST_NAME);
      need(info, 'the list is not on the server');
      listUrl = info.url;
      const remote = (workspace.store.getState().tables.lists.get(listId)?.sync as ListSync | undefined)?.remote;
      need(remote && withSlash(remote.href) === withSlash(info.url), 'the local list does not hold the server address');
    });

    await step('3. subtask: a parent and its child reach the server with RELATED-TO', async () => {
      workspace.store.transact((tx) => {
        const parentId = tx.newId();
        tx.put('tasks', parentId, { id: parentId, listId, task: { uid: PARENT, title: 'Parent', completed: false, tags: [], sortOrder: 1024 } });
        const childId = tx.newId();
        tx.put('tasks', childId, { id: childId, listId, task: { uid: CHILD, parentUid: PARENT, title: 'Child', completed: false, tags: [], sortOrder: 1024 } });
      });
      await workspace.sync();
      await serverTask(listUrl, PARENT);
      const child = await serverTask(listUrl, CHILD);
      const unfolded = child.obj.ics.replace(/\r?\n[ \t]/g, '');
      need(new RegExp(`^RELATED-TO(;RELTYPE=PARENT)?:${PARENT}\\r?$`, 'm').test(unfolded), 'the child has no RELATED-TO for its parent');
      need(child.task.parentUid === PARENT, 'the child does not read back as a subtask');
    });

    await step('4. dates: all-day and timed dates reach the server as DATE and UTC values and read back the same', async () => {
      workspace.store.transact((tx) => {
        for (const [uid, dates] of Object.entries(DATES)) {
          const id = tx.newId();
          tx.put('tasks', id, { id, listId, task: { uid, title: `Dated ${uid.slice(-5)}`, completed: false, tags: [], sortOrder: 2048, ...dates } });
        }
      });
      await workspace.sync();
      const day = await serverTask(listUrl, DAY);
      need(hasLine(day.obj.ics, 'DUE;VALUE=DATE:20270115') && hasLine(day.obj.ics, 'DTSTART;VALUE=DATE:20270114'), 'the all-day dates are not DATE values on the wire');
      const timed = await serverTask(listUrl, TIMED);
      need(hasLine(timed.obj.ics, 'DUE:20270115T143000Z') && hasLine(timed.obj.ics, 'DTSTART:20270115T090000Z'), 'the timed dates are not UTC values on the wire');
      for (const [uid, { task }] of [[DAY, day], [TIMED, timed]] as const) {
        need(task.due === DATES[uid].due && task.start === DATES[uid].start, 'the dates do not read back the same');
      }
    });

    await step('5. dates: another client\'s due in a named zone reads as the same instant here', async () => {
      const { obj } = await serverTask(listUrl, TIMED);
      await other.updateTodo(obj, zonedDue(obj.ics));
      await workspace.sync();
      const { obj: now, task } = await serverTask(listUrl, TIMED);
      need(hasLine(now.ics, ZONED_DUE), 'the server does not hold the zoned due');
      need(task.due === DATES[TIMED].due, 'the zoned due does not read as the same instant');
      need(workspace.task(listId, TIMED)?.due === DATES[TIMED].due, 'the device due changed');
      need(noConflicts(), 'a conflict was recorded');
    });

    await step(`6. dates: a second read in ${SECOND_ZONE} gives the same values`, async () => {
      const read = readDatesInZone(SECOND_ZONE, LIST_NAME, Object.keys(DATES));
      need(read.zone === SECOND_ZONE && read.offset !== new Date('2027-01-15T12:00:00Z').getTimezoneOffset(), 'the second read did not run in another zone');
      for (const [uid, dates] of Object.entries(DATES)) {
        need(read.dates[uid]?.due === dates.due && read.dates[uid]?.start === dates.start, 'the second read gives other dates');
      }
    });

    await step('7. merge: a local rename and another client\'s notes both land, no conflict', async () => {
      await otherEdit(listUrl, PARENT, { notes: 'Notes from another client' });
      rename(listId, PARENT, 'Parent renamed here');
      await workspace.sync();
      const { task } = await serverTask(listUrl, PARENT);
      need(task.title === 'Parent renamed here', 'the rename is not on the server');
      need(task.notes === 'Notes from another client', 'the other client\'s notes are not on the server');
      need(workspace.task(listId, PARENT)?.notes === 'Notes from another client', 'the notes did not reach the device');
      need(workspace.conflicts.getSnapshot().conflicts.length === 0, 'a conflict was recorded');
    });

    // One scalar field set on both sides is asked (#10); a title clash would keep a copy (#3, decision 13).
    await step('8. conflict: the link set differently on both sides; resolving with cloud writes it', async () => {
      await otherEdit(listUrl, PARENT, { url: 'https://example.com/from-the-web' });
      workspace.store.transact((tx) => void updateTask(tx, listId, PARENT, { url: 'https://example.com/from-this-iphone' }));
      await workspace.sync();
      const cid = conflictId({ kind: 'list', id: listId }, PARENT, 'fields');
      need(workspace.conflicts.has(cid), `no fields conflict (conflicts: ${workspace.conflicts.getSnapshot().conflicts.length})`);
      need(workspace.task(listId, PARENT)?.url === 'https://example.com/from-this-iphone', 'the local edit is not kept while held');
      await workspace.conflicts.resolve(cid, { kind: 'fields', choices: { url: 'cloud' } });
      await workspace.sync();
      need(!workspace.conflicts.has(cid), 'the conflict is still there');
      need((await serverTask(listUrl, PARENT)).task.url === 'https://example.com/from-the-web', 'the server link is not the cloud one');
      need(workspace.task(listId, PARENT)?.url === 'https://example.com/from-the-web', 'the device link is not the cloud one');
    });

    await step(`9. move: the child moves to "${TEST_LIST_NAME}" with its UID`, async () => {
      const target = findTestList(await otherLists.listTaskLists());
      need(target, `there is no "${TEST_LIST_NAME}" list (run npm run nc:setup -- --create)`);
      const targetId = localListId(TEST_LIST_NAME);
      need(targetId, `"${TEST_LIST_NAME}" was not pulled`);
      const moved = workspace.moveTask(listId, CHILD, targetId);
      need(moved.uid === CHILD, 'the move gave the child a new uid');
      await workspace.sync();
      const there = await serverTask(target.url, CHILD);
      need(there.task.parentUid === undefined, 'the moved child still points at its parent');
      need((await serverObjects(listUrl, CHILD)).length === 0, 'the child is still in the throwaway list');
    });

    await step('10. delete: the throwaway list is gone from the server', async () => {
      await workspace.deleteList(listId);
      await workspace.sync();
      need(!(await serverList(LIST_NAME)), 'the list is still on the server');
    });

    // The location change is its own part: it runs after a failure above too.
    failed = false;
    let relocateId = '';
    let relocateUrl = '';

    await step('11. relocate: a device list with two tasks moves to Nextcloud; the server has the list and both tasks', async () => {
      relocateId = workspace.store.transact((tx) => {
        const id = createList(tx, { name: RELOCATE_NAME, color: '#34C759' });
        for (const [uid, title] of [[RELOCATE_A, 'Relocate A'], [RELOCATE_B, 'Relocate B']]) {
          const taskId = tx.newId();
          tx.put('tasks', taskId, { id: taskId, listId: id, task: { uid, title, completed: false, tags: [], sortOrder: 1024 } });
        }
        return id;
      });
      need(!tables().lists.get(relocateId)?.sync, 'the new list is not on the device');
      workspace.setLocation('list', relocateId, 'nextcloud');
      await workspace.sync();
      const found = await serverLists(RELOCATE_NAME);
      need(found.length === 1, `expected one list on the server, found ${found.length}`);
      relocateUrl = found[0].url;
      const remote = remoteOf(relocateId);
      need(remote && withSlash(remote) === withSlash(relocateUrl), 'the local list does not hold the server address');
      await serverTask(relocateUrl, RELOCATE_A);
      await serverTask(relocateUrl, RELOCATE_B);
      need(noConflicts(), 'a conflict was recorded');
    });

    await step('12. relocate: another client\'s edit merges, then the list moves to the device; gone from the server, kept here without sync', async () => {
      await otherEdit(relocateUrl, RELOCATE_A, { notes: RELOCATE_NOTES });
      workspace.setLocation('list', relocateId, null);
      await workspace.sync();
      need(workspace.task(relocateId, RELOCATE_A)?.notes === RELOCATE_NOTES, 'the other client\'s edit did not reach the device');
      need(workspace.task(relocateId, RELOCATE_B), 'a task is missing on the device');
      const servers = await otherLists.listTaskLists();
      need(!servers.some((l) => l.serverDisplayName === RELOCATE_NAME || withSlash(l.url) === withSlash(relocateUrl)), 'the list is still on the server');
      const row = tables().lists.get(relocateId);
      need(row && row.sync === undefined, 'the device list is gone or still synced');
      need([...tables().tasks.values()].filter((t) => t.data.listId === relocateId).every((t) => t.sync === undefined), 'a task is still synced');
      need(noConflicts(), 'a conflict was recorded');
    });
  } finally {
    try {
      await workspace.disconnect();
      workspace.dispose();
    } finally {
      await cleanup();
    }
  }
}

/**
 * Removes what this run left on the server: every list with one of its names (the guard deletes
 * only lists this run created) and the moved child. Each delete is tried on its own.
 */
async function cleanup(): Promise<void> {
  const name = 'cleanup: nothing of this run is left on the server';
  const errors: string[] = [];
  const attempt = async (remove: () => Promise<void>) => {
    try {
      await remove();
    } catch (error) {
      errors.push(safeDetail(error));
    }
  };
  try {
    // Each name's listing and deletes on their own: a failed read of one doesn't skip the other.
    for (const runName of [LIST_NAME, RELOCATE_NAME]) {
      await attempt(async () => {
        for (const leftover of await serverLists(runName)) await attempt(() => guardedLists.deleteList(leftover.url));
      });
    }
    const standing = findTestList(await otherLists.listTaskLists());
    if (standing) {
      for (const uid of [PARENT, CHILD]) {
        await attempt(async () => {
          for (const { obj } of await serverObjects(standing.url, uid)) await attempt(() => other.deleteTodo(obj));
        });
      }
    }
    const listsLeft = (await serverLists(LIST_NAME)).length + (await serverLists(RELOCATE_NAME)).length;
    const tasksLeft = standing ? (await serverObjects(standing.url, PARENT)).length + (await serverObjects(standing.url, CHILD)).length : 0;
    check(name, listsLeft === 0 && tasksLeft === 0, errors[0] ?? (listsLeft || tasksLeft ? `${listsLeft} lists and ${tasksLeft} tasks left` : ''));
  } catch (error) {
    check(name, false, safeDetail(error));
  }
}

/** TIMED's ICS with its DUE in a named zone (the same instant) and that zone's VTIMEZONE, as the web app writes it. */
function zonedDue(ics: string): string {
  const lines = unfold(ics).split(/\r?\n/);
  const out: string[] = [];
  for (const line of lines) {
    if (line === 'BEGIN:VTODO') out.push(...LOS_ANGELES);
    out.push(/^DUE[;:]/.test(line) ? ZONED_DUE : line);
  }
  return out.join('\r\n');
}

interface ZoneRead {
  zone: string;
  /** `getTimezoneOffset()` of a January instant in the reading process. */
  offset: number;
  dates: Record<string, { due?: string; start?: string }>;
}

/**
 * Reads the dated tasks again in a child process whose zone is `zone` (TZ), with the same codec
 * and a guarded client of its own. Only its JSON answer is used: dates of this run's synthetic
 * tasks, or an error category. Its other output is dropped.
 */
function readDatesInZone(zone: string, list: string, uids: string[]): ZoneRead {
  const tsx = path.resolve(__dirname, '..', 'node_modules', '.bin', 'tsx');
  const child = spawnSync(tsx, [__filename, READ_DATES], {
    env: { ...process.env, TZ: zone, [READ_DATES_ENV]: JSON.stringify({ list, uids }) },
    encoding: 'utf8',
    timeout: 120_000,
  });
  let answer: Partial<ZoneRead> & { error?: string };
  try {
    answer = JSON.parse((child.stdout ?? '').trim().split('\n').pop() ?? '');
  } catch {
    throw new StepFailure('the second read gave no answer');
  }
  if (answer.error !== undefined) throw new StepFailure(`the second read failed (${answer.error})`);
  need(typeof answer.zone === 'string' && typeof answer.offset === 'number' && answer.dates, 'the second read gave no answer');
  return answer as ZoneRead;
}

/** The child side of `readDatesInZone`: one JSON line on stdout. */
async function readDates(): Promise<void> {
  try {
    const { list, uids } = JSON.parse(process.env[READ_DATES_ENV] ?? '') as { list: string; uids: string[] };
    need(isTestName(list), 'the second read was not given a test list');
    const info = await serverList(list);
    need(info, 'the list is not on the server');
    const dates: ZoneRead['dates'] = {};
    for (const uid of uids) {
      const { task } = await serverTask(info.url, uid);
      dates[uid] = { due: task.due, start: task.start };
    }
    const read: ZoneRead = {
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      offset: new Date('2027-01-15T12:00:00Z').getTimezoneOffset(),
      dates,
    };
    console.log(JSON.stringify(read));
  } catch (error) {
    console.log(JSON.stringify({ error: safeDetail(error) }));
    process.exitCode = 1;
  }
}

if (process.argv.includes(READ_DATES)) {
  void readDates();
} else {
  main()
    .catch((error) => check('run', false, safeDetail(error)))
    .finally(() => {
      const bad = results.filter((r) => !r.ok);
      console.log(`\n${results.length - bad.length}/${results.length} checks passed (run ${runId}).`);
      process.exitCode = bad.length ? 1 : 0;
    });
}
