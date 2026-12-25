/**
 * Manual integration run of the sync engine against the real Nextcloud task lists: a `Workspace`
 * over in-memory storage, connected to the Nextcloud lists adapter, syncs a throwaway list named
 * "Spike Test <timestamp>" and the standing list "Spike Test". It creates the throwaway list, a
 * parent with a subtask, merges a rename with another client's notes edit, records and resolves a
 * same-field conflict, moves the subtask to "Spike Test" and deletes the throwaway list again. A
 * `finally` removes the throwaway list and the moved subtask, also on failure (Nextcloud moves a
 * deleted list to its trash bin).
 *
 * Only lists whose server display name starts with "Spike Test" are synced (`includeList`), and
 * every write goes through scripts/lib/testScope.ts: tasks through `testScopedStore`, lists
 * through the guarded collections below. Output is step names and pass/fail only: failures show
 * an error category, never a raw message, a URL or a name.
 *
 *   npm run nc:lists
 */
import { createListsBackend } from '../src/data/backends/nextcloud';
import type { BackendAdapter } from '../src/data/backends/types';
import {
  CalDavClient,
  CalDavCollections,
  CalDavTodoStore,
  withSlash,
  type ListCollections,
  type TaskListInfo,
  type TodoObject,
  type TodoStore,
} from '../src/data/caldav';
import type { ListSync } from '../src/data/engine/types';
import { errorCategory } from '../src/data/errorText';
import { LocalMeta, MemoryKeyValueStore } from '../src/data/local';
import { updateTask } from '../src/data/store/lists';
import { conflictId } from '../src/data/sync/conflicts';
import { MemorySyncStore } from '../src/data/sync/store';
import { Workspace } from '../src/data/workspace';
import { parseTodo, updateTodoIcs, type Task } from '../src/model';
import { loadAccount } from './lib/localConfig';
import {
  assertTestList,
  assertTestName,
  findTestList,
  isTestName,
  OutsideTestScopeError,
  TEST_LIST_NAME,
  TEST_PREFIX,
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

/**
 * The list collections with every write guarded: a new list must carry a test name and a plain
 * slug; an update or delete must target a listed "Spike Test…" list (looked up afresh) and goes
 * to its checked, canonical URL; a rename must keep a test name.
 */
function testScopedLists(lists: ListCollections, lookup: TaskListLookup): ListCollections {
  return {
    listTaskLists: () => lists.listTaskLists(),
    async createList(input, slug) {
      assertTestName(input.displayName);
      if (slug !== undefined && (slug === '' || slug === '.' || slug === '..' || /[/\\]/.test(slug))) {
        throw new OutsideTestScopeError('the list address is not a single path segment');
      }
      return lists.createList(input, slug);
    },
    async updateList(url, patch) {
      const list = await assertTestList(lookup, url);
      if (patch.displayName !== undefined) assertTestName(patch.displayName);
      return lists.updateList(list.url, patch);
    },
    async deleteList(url) {
      const list = await assertTestList(lookup, url);
      return lists.deleteList(list.url);
    },
  };
}

const account = loadAccount();
const runId = Date.now().toString(36);
const LIST_NAME = `${TEST_PREFIX} ${new Date().toISOString().slice(0, 19).replace('T', ' ')}`;
const PARENT = `spike-${runId}-parent`;
const CHILD = `spike-${runId}-child`;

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

const serverList = async (name: string): Promise<TaskListInfo | undefined> =>
  (await otherLists.listTaskLists()).find((l) => l.serverDisplayName === name);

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

/** Another client sets fields of a task on the server, onto its stored ICS. */
async function otherEdit(listUrl: string, uid: string, patch: Partial<Task>): Promise<void> {
  const { obj, task } = await serverTask(listUrl, uid);
  await other.updateTodo(obj, updateTodoIcs(obj.ics, task, { ...task, ...patch }).ics);
}

const listRows = () => [...workspace.store.getState().tables.lists].filter(([, row]) => !row.sync?.deleted);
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
      workspace.connect(adapter);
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

    await step('4. merge: a local rename and another client\'s notes both land, no conflict', async () => {
      await otherEdit(listUrl, PARENT, { notes: 'Notes from another client' });
      rename(listId, PARENT, 'Parent renamed here');
      await workspace.sync();
      const { task } = await serverTask(listUrl, PARENT);
      need(task.title === 'Parent renamed here', 'the rename is not on the server');
      need(task.notes === 'Notes from another client', 'the other client\'s notes are not on the server');
      need(workspace.task(listId, PARENT)?.notes === 'Notes from another client', 'the notes did not reach the device');
      need(workspace.conflicts.getSnapshot().conflicts.length === 0, 'a conflict was recorded');
    });

    await step('5. conflict: the same title edited on both sides; resolving with cloud writes it', async () => {
      await otherEdit(listUrl, PARENT, { title: 'Parent from the web' });
      rename(listId, PARENT, 'Parent from this iPhone');
      await workspace.sync();
      const cid = conflictId({ kind: 'list', id: listId }, PARENT, 'fields');
      need(workspace.conflicts.has(cid), `no fields conflict (conflicts: ${workspace.conflicts.getSnapshot().conflicts.length})`);
      need(workspace.task(listId, PARENT)?.title === 'Parent from this iPhone', 'the local edit is not kept while held');
      await workspace.conflicts.resolve(cid, { kind: 'fields', choices: { title: 'cloud' } });
      await workspace.sync();
      need(!workspace.conflicts.has(cid), 'the conflict is still there');
      need((await serverTask(listUrl, PARENT)).task.title === 'Parent from the web', 'the server title is not the cloud one');
      need(workspace.task(listId, PARENT)?.title === 'Parent from the web', 'the device title is not the cloud one');
    });

    await step(`6. move: the child moves to "${TEST_LIST_NAME}" with its UID`, async () => {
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

    await step('7. delete: the throwaway list is gone from the server', async () => {
      await workspace.deleteList(listId);
      await workspace.sync();
      need(!(await serverList(LIST_NAME)), 'the list is still on the server');
    });
  } finally {
    await workspace.disconnect();
    workspace.dispose();
    await cleanup();
  }
}

/** Removes what this run left on the server: the throwaway list and the moved child. */
async function cleanup(): Promise<void> {
  try {
    const leftover = await serverList(LIST_NAME);
    if (leftover) await guardedLists.deleteList(leftover.url);
    const standing = findTestList(await otherLists.listTaskLists());
    if (standing) {
      for (const uid of [PARENT, CHILD]) {
        for (const { obj } of await serverObjects(standing.url, uid)) await other.deleteTodo(obj);
      }
    }
    const listLeft = !!(await serverList(LIST_NAME));
    const tasksLeft = standing ? (await serverObjects(standing.url, PARENT)).length + (await serverObjects(standing.url, CHILD)).length : 0;
    check('cleanup: nothing of this run is left on the server', !listLeft && tasksLeft === 0);
  } catch (error) {
    check('cleanup: nothing of this run is left on the server', false, safeDetail(error));
  }
}

main()
  .catch((error) => check('run', false, safeDetail(error)))
  .finally(() => {
    const bad = results.filter((r) => !r.ok);
    console.log(`\n${results.length - bad.length}/${results.length} checks passed (run ${runId}).`);
    process.exitCode = bad.length ? 1 : 0;
  });
