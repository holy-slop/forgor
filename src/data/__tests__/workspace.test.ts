import { createDemoAdapter } from '../backends/demo';
import type { BackendAdapter } from '../backends/types';
import { MemoryDeckServer } from '../deck/memoryServer';
import { MemoryListCollections } from '../demo/collections';
import { LocalMeta, MemoryKeyValueStore } from '../local';
import { MemoryTodoStore } from '../memoryStore';
import { deleteTasks, updateTask } from '../store/lists';
import { makeWorkspace } from '../store/__tests__/fixtures';
import { conflictId } from '../sync/conflicts';
import { MemorySyncStore } from '../sync/store';
import { Workspace } from '../workspace';
import { listEntry, todoIcs } from './helpers/caldav';

describe('Workspace', () => {
  it('makeWorkspace seeds lists, tasks, boards, columns, cards and labels', async () => {
    const { workspace, ids } = await makeWorkspace({
      lists: [{ name: 'Home', tasks: [{ title: 'milk' }] }],
      boards: [{
        title: 'Plan',
        columns: [{ title: 'Todo', cards: [{ title: 'c1' }] }],
        labels: [{ title: 'Urgent', color: 'ff0000' }],
      }],
    });
    const s = workspace.store.getState();
    expect(s.tables.lists.get(ids.Home)!.data.name).toBe('Home');
    expect(workspace.task(ids.Home, 'milk')!.title).toBe('milk');
    expect(s.tables.boards.get(ids.Plan)!.data.title).toBe('Plan');
    expect(s.tables.columns.get(ids.Todo)!.data.boardId).toBe(ids.Plan);
    expect(s.tables.cards.get(ids.c1)!.data.columnId).toBe(ids.Todo);
    expect(s.tables.labels.get(ids.Urgent)!.data.boardId).toBe(ids.Plan);
    expect(ids.Home).toBe('id1');
  });

  it('deleteList cascades to groups and preferences', async () => {
    const { workspace, ids } = await makeWorkspace({ lists: [{ name: 'A', tasks: [{ title: 'x' }] }, { name: 'B' }] });
    const { meta } = workspace;
    await meta.setGroups([{ id: 'g', name: 'G', listIds: [ids.A, ids.B] }]);
    await meta.setListPrefs(ids.A, { sort: 'due', showCompleted: true });
    await workspace.deleteList(ids.A);
    expect((await meta.getGroups())[0].listIds).toEqual([ids.B]);
    expect(await meta.getListPrefs(ids.A)).toBeNull();
    expect(workspace.store.getState().tables.lists.has(ids.A)).toBe(false);
    expect(workspace.store.getState().index.tasksByList.has(ids.A)).toBe(false);
  });

  it('deleteBoard removes the board and its preferences', async () => {
    const { workspace, ids } = await makeWorkspace({ boards: [{ title: 'P', columns: [{ title: 'C', cards: [{ title: 'k' }] }] }] });
    await workspace.meta.setBoardPrefs(ids.P, { view: 'columns' });
    await workspace.deleteBoard(ids.P);
    expect(await workspace.meta.getBoardPrefs(ids.P)).toBeNull();
    expect(workspace.store.getState().tables.cards.has(ids.k)).toBe(false);
  });

  it('deleteBoard leaves groups alone (they hold list ids only)', async () => {
    const { workspace, ids } = await makeWorkspace({ lists: [{ name: 'A' }], boards: [{ title: 'P' }] });
    const groups = [{ id: 'g', name: 'G', listIds: [ids.A, ids.P] }];
    await workspace.meta.setGroups(groups);
    await workspace.deleteBoard(ids.P);
    expect(await workspace.meta.getGroups()).toEqual(groups);
  });

  it('editTag merges into an existing label', async () => {
    const { workspace, ids } = await makeWorkspace({
      lists: [{ name: 'L', tasks: [{ title: 't', tags: ['urgent!'] }, { title: 'u', tags: ['other'] }] }],
      boards: [{
        title: 'B',
        columns: [{ title: 'C', cards: [{ title: 'both' }, { title: 'one' }, { title: 'none' }] }],
        labels: [{ title: 'Urgent', color: '111111' }, { title: 'urgent!', color: '222222' }],
      }],
    });
    workspace.store.transact((tx) => {
      for (const [card, labelIds] of [['both', [ids.Urgent, ids['urgent!']]], ['one', [ids['urgent!']]]] as const) {
        const row = tx.get('cards', ids[card])!;
        tx.put('cards', ids[card], { ...row.data, labelIds: [...labelIds] });
      }
    });
    const result = workspace.editTag('urgent!', 'Urgent');
    expect(result).toEqual({ changed: 3 });
    const s = workspace.store.getState();
    expect(s.index.labelsByBoard.get(ids.B)!.map((l) => l.title)).toEqual(['Urgent']);
    expect(s.tables.cards.get(ids.both)!.data.labelIds).toEqual([ids.Urgent]);
    expect(s.tables.cards.get(ids.one)!.data.labelIds).toEqual([ids.Urgent]);
    expect(workspace.task(ids.L, 't')!.tags).toEqual(['Urgent']);
    expect(workspace.task(ids.L, 'u')!.tags).toEqual(['other']);
  });

  it('editTag with null removes the tag from reminders and the label from boards', async () => {
    const { workspace, ids } = await makeWorkspace({
      lists: [{ name: 'L', tasks: [{ title: 't', tags: ['x', 'y'] }] }],
      boards: [{ title: 'B', columns: [{ title: 'C', cards: [{ title: 'k' }] }], labels: [{ title: 'X', color: '111111' }] }],
    });
    workspace.store.transact((tx) => {
      const row = tx.get('cards', ids.k)!;
      tx.put('cards', ids.k, { ...row.data, labelIds: [ids.X] });
    });
    expect(workspace.editTag('x', null)).toEqual({ changed: 2 });
    const s = workspace.store.getState();
    expect(s.index.labelsByBoard.get(ids.B)).toBeUndefined();
    expect(s.tables.cards.get(ids.k)!.data.labelIds).toEqual([]);
    expect(workspace.task(ids.L, 't')!.tags).toEqual(['y']);
    await workspace.persisted();
  });

  it('moveTask returns the new uid when it collides', async () => {
    const { workspace, ids } = await makeWorkspace({
      lists: [{ name: 'A', tasks: [{ title: 'same', uid: 'u' }] }, { name: 'B', tasks: [{ title: 'other', uid: 'u' }] }],
    });
    const moved = workspace.moveTask(ids.A, 'u', ids.B);
    expect(moved.uid).not.toBe('u');
    expect(workspace.task(ids.B, moved.uid)!.title).toBe('same');
    expect(workspace.task(ids.B, 'u')!.title).toBe('other');
    expect(workspace.task(ids.A, 'u')).toBeUndefined();
  });

  it('keeps one session per id until dispose', async () => {
    const { workspace, ids } = await makeWorkspace({ lists: [{ name: 'A' }], boards: [{ title: 'P' }] });
    expect(workspace.listSession(ids.A)).toBe(workspace.listSession(ids.A));
    expect(workspace.boardSession(ids.P)).toBe(workspace.boardSession(ids.P));
    workspace.dispose();
  });

  it('existingListSession gives the session while the list exists and never makes one for a deleted list', async () => {
    const { workspace, ids } = await makeWorkspace({ lists: [{ name: 'A' }, { name: 'B' }] });
    const made = jest.spyOn(workspace, 'listSession');
    const a = workspace.existingListSession(ids.A);
    expect(a).toBe(workspace.listSession(ids.A));
    await workspace.deleteList(ids.A);
    made.mockClear();
    expect(workspace.existingListSession(ids.A)).toBeUndefined();
    expect(workspace.existingListSession('missing')).toBeUndefined();
    expect(made).not.toHaveBeenCalled();
    expect(workspace.existingListSession(ids.B)?.listId).toBe(ids.B);
    workspace.dispose();
  });

  it('existingBoardSession gives the session while the board exists and never makes one for a deleted board', async () => {
    const { workspace, ids } = await makeWorkspace({ boards: [{ title: 'P' }, { title: 'Q' }] });
    const made = jest.spyOn(workspace, 'boardSession');
    // Made on first use for a board on the device, then the same one.
    const p = workspace.existingBoardSession(ids.P);
    expect(p).toBe(workspace.boardSession(ids.P));
    await workspace.deleteBoard(ids.P);
    made.mockClear();
    expect(workspace.existingBoardSession(ids.P)).toBeUndefined();
    expect(workspace.existingBoardSession('missing')).toBeUndefined();
    expect(made).not.toHaveBeenCalled();
    expect(workspace.existingBoardSession(ids.Q)?.boardId).toBe(ids.Q);
    workspace.dispose();
  });
});

const WORK = listEntry('memory://demo/work/', 'Work', { color: '#007AFF', order: 1 });
const DONE = { STATUS: 'COMPLETED', COMPLETED: '20261214T100000Z' };

/** The demo adapter over its own memory servers, with Work holding the given tasks (uid -> title). */
function demo(tasks: Record<string, string | Record<string, string>> = {}) {
  const todos = new MemoryTodoStore(WORK.url);
  const lists = new MemoryListCollections([WORK], (url) => todos.addList(url));
  for (const [uid, task] of Object.entries(tasks)) {
    const fields = typeof task === 'string' ? { SUMMARY: task } : task;
    todos.seed(uid, todoIcs({ UID: uid, DTSTAMP: '20261201T090000Z', ...fields }), WORK.url);
  }
  const adapter = createDemoAdapter({ lists, todos });
  /** Counts the passes: each one lists the containers first. */
  const passes = jest.spyOn(adapter.lists!, 'listContainers');
  const writes = () => todos.calls.filter((c) => /^(PUT|DELETE|MOVE)/.test(c));
  const url = (uid: string) => `${WORK.url}${uid}.ics`;
  return { todos, lists, adapter, passes, writes, url };
}

/** The local id of the list with that name. */
function listIdOf(workspace: Workspace, name: string): string {
  const found = [...workspace.store.getState().tables.lists].find(([, row]) => row.data.name === name);
  if (!found) throw new Error(`No list named ${name}`);
  return found[0];
}

/** Lets the pending passes and their requests run (fake timers). */
async function settle(ms = 0): Promise<void> {
  await jest.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 20; i++) await jest.advanceTimersByTimeAsync(0);
}

const rename = (workspace: Workspace, listId: string, uid: string, title: string) =>
  workspace.store.transact((tx) => void updateTask(tx, listId, uid, { title }));

describe('Workspace with a backend', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('connect pulls the demo lists into the store; a user edit triggers a pass (debounced) that sends it', async () => {
    const { workspace } = await makeWorkspace();
    const server = demo({ m: 'buy milk' });
    expect(workspace.backend).toBeUndefined();
    workspace.connect(server.adapter);
    expect(workspace.backend).toEqual({ id: 'demo', label: 'Demo Server', lists: true, boards: false });
    await workspace.sync();
    const id = listIdOf(workspace, 'Work');
    expect(workspace.store.getState().tables.lists.get(id)!.sync?.backend).toBe('demo');
    expect(workspace.task(id, 'm')!.title).toBe('buy milk');

    server.passes.mockClear();
    rename(workspace, id, 'm', 'buy oat milk');
    await settle(299);
    expect(server.passes).not.toHaveBeenCalled();
    await settle(1);
    expect(server.passes).toHaveBeenCalledTimes(1);
    expect(server.writes()).toEqual(['PUT m.ics']);
    expect(server.todos.objects.get(server.url('m'))!.ics).toContain('SUMMARY:buy oat milk');
    await workspace.disconnect();
  });

  it('a second connect throws; sync resolves at once with nothing connected', async () => {
    const { workspace } = await makeWorkspace();
    await expect(workspace.sync()).resolves.toBeUndefined();
    const server = demo();
    workspace.connect(server.adapter);
    expect(() => workspace.connect(demo().adapter)).toThrow();
    await workspace.disconnect();
  });

  it('engine transactions do not trigger passes', async () => {
    const { workspace } = await makeWorkspace();
    const edits = jest.fn();
    workspace.store.subscribeEdits(edits);
    const server = demo({ a: 'A', b: 'B' });
    workspace.connect(server.adapter);
    await workspace.sync({ full: true });
    expect(workspace.task(listIdOf(workspace, 'Work'), 'a')).toBeDefined();
    expect(edits).not.toHaveBeenCalled();
    server.passes.mockClear();
    await settle(10_000);
    expect(server.passes).not.toHaveBeenCalled();
    await workspace.disconnect();
  });

  it('draft writes do not wake sync', async () => {
    const { workspace } = await makeWorkspace();
    const server = demo();
    workspace.connect(server.adapter);
    await workspace.sync();
    server.passes.mockClear();
    workspace.store.transact((tx) => tx.put('drafts', 'comment:c1', { key: 'comment:c1', text: 'typing', rev: 1 }));
    await settle(10_000);
    expect(server.passes).not.toHaveBeenCalled();
    await workspace.disconnect();
  });

  it('a second pass with no changes reads no list contents (the demo lists carry tokens)', async () => {
    const { workspace } = await makeWorkspace();
    const server = demo({ m: 'buy milk' });
    workspace.connect(server.adapter);
    await workspace.sync();
    const from = server.todos.calls.length;
    await workspace.sync();
    expect(server.todos.calls.slice(from)).toEqual([]);
    await workspace.disconnect();
  });

  it('a new list goes to the connected lists backend', async () => {
    const { workspace } = await makeWorkspace();
    const server = demo();
    workspace.connect(server.adapter);
    await workspace.sync();
    const id = workspace.createList({ name: 'Errands', color: '#FF2D55' });
    expect(workspace.store.getState().tables.lists.get(id)!.sync).toEqual({ backend: 'demo' });
    await workspace.sync();
    expect((await server.lists.listTaskLists()).map((l) => l.displayName)).toContain('Errands');
    await workspace.disconnect();
  });

  it('with a boards-only adapter a new list stays on the device', async () => {
    const { workspace } = await makeWorkspace();
    const boardsOnly: BackendAdapter = { ...createDemoAdapter({ deck: new MemoryDeckServer() }), id: 'boards-only', label: 'Boards Only' };
    workspace.connect(boardsOnly);
    expect(workspace.backend).toEqual({ id: 'boards-only', label: 'Boards Only', lists: false, boards: true });
    const id = workspace.createList({ name: 'Errands', color: '#FF2D55' });
    expect(workspace.store.getState().tables.lists.get(id)!.sync).toBeUndefined();
    await workspace.disconnect();
  });

  it('notices reach the list session', async () => {
    const { workspace } = await makeWorkspace();
    const server = demo({ p: { SUMMARY: 'Parent', ...DONE } });
    workspace.connect(server.adapter);
    await workspace.sync();
    const id = listIdOf(workspace, 'Work');
    workspace.store.transact((tx) => void deleteTasks(tx, id, ['p'], 'clear'));
    server.todos.seed('k', todoIcs({ UID: 'k', SUMMARY: 'Kid', 'RELATED-TO;RELTYPE=PARENT': 'p', DTSTAMP: '20261201T090000Z' }), WORK.url);
    await workspace.sync();
    expect(workspace.listSession(id).getSnapshot().notice).toBe(`"Parent" has a new open subtask on the server, so it wasn't deleted.`);
    expect(server.writes()).toEqual([]);
    await workspace.disconnect();
  });

  it('a list removed by sync forgets its LocalMeta', async () => {
    const { workspace } = await makeWorkspace();
    const server = demo();
    workspace.connect(server.adapter);
    await workspace.sync();
    const id = listIdOf(workspace, 'Work');
    await workspace.meta.setListPrefs(id, { sort: 'due', showCompleted: true });
    await workspace.meta.setGroups([{ id: 'g', name: 'G', listIds: [id] }]);
    await server.lists.deleteList(WORK.url);
    await workspace.sync();
    expect(workspace.store.getState().tables.lists.has(id)).toBe(false);
    await settle();
    expect(await workspace.meta.getListPrefs(id)).toBeNull();
    expect((await workspace.meta.getGroups())[0].listIds).toEqual([]);
    await workspace.disconnect();
  });

  it('conflicts are hydrated by start and resolved after a restart; a resolution starts a pass', async () => {
    const records = new MemorySyncStore();
    const meta = new LocalMeta(new MemoryKeyValueStore());
    const server = demo({ m: 'buy milk' });
    const first = new Workspace({ records, meta });
    await first.start();
    first.connect(server.adapter);
    await first.sync();
    const id = listIdOf(first, 'Work');
    // A link set on both sides: one clashing field, so it is asked about (decision 13).
    server.todos.tamper(server.url('m'), (ics) => ics.replace('SUMMARY:buy milk', 'SUMMARY:buy milk\r\nURL:https://soy.test'));
    first.store.transact((tx) => void updateTask(tx, id, 'm', { url: 'https://oat.test' }));
    await first.sync();
    const cid = conflictId({ kind: 'list', id }, 'm', 'fields');
    expect(first.conflicts.has(cid)).toBe(true);
    await first.disconnect();
    await first.persisted();
    first.dispose();

    const second = new Workspace({ records, meta });
    expect(second.conflicts.getSnapshot().loaded).toBe(false);
    await second.start();
    expect(second.conflicts.getSnapshot()).toMatchObject({ loaded: true, conflicts: [expect.objectContaining({ id: cid })] });
    second.connect(server.adapter);
    await second.sync();
    server.passes.mockClear();
    const before = server.writes().length;
    await second.conflicts.resolve(cid, { kind: 'fields', choices: { url: 'mine' } });
    expect(second.conflicts.has(cid)).toBe(false);
    // Written as a sync transaction, so no edit trigger: the resolution asks for the pass itself.
    await settle();
    expect(server.passes).toHaveBeenCalledTimes(1);
    expect(server.writes().slice(before)).toEqual(['PUT m.ics']);
    expect(server.todos.objects.get(server.url('m'))!.ics).toContain('URL:https://oat.test');
    await second.disconnect();
  });

  it('disconnect stops passes; rows keep their sync metadata; a later connect syncs again', async () => {
    const { workspace } = await makeWorkspace();
    const server = demo({ m: 'buy milk' });
    workspace.connect(server.adapter);
    await workspace.sync();
    const id = listIdOf(workspace, 'Work');
    const synced = workspace.store.getState().tables.lists.get(id)!.sync;
    await workspace.disconnect();
    expect(workspace.backend).toBeUndefined();

    server.passes.mockClear();
    rename(workspace, id, 'm', 'buy oat milk');
    await workspace.sync();
    await settle(600_000);
    expect(server.passes).not.toHaveBeenCalled();
    expect(server.writes()).toEqual([]);
    expect(workspace.store.getState().tables.lists.get(id)!.sync).toEqual(synced);
    const task = [...workspace.store.getState().tables.tasks.values()].find((r) => r.data.task.uid === 'm')!;
    expect(task.sync?.backend).toBe('demo');

    workspace.connect(server.adapter);
    await workspace.sync();
    expect(server.writes()).toEqual(['PUT m.ics']);
    await workspace.disconnect();
  });

  it('disconnect waits for the running pass', async () => {
    const { workspace } = await makeWorkspace();
    const server = demo({ m: 'buy milk' });
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    server.todos.beforeRequest = (call) => (call === 'REPORT' ? gate : undefined);
    workspace.connect(server.adapter);
    await settle();
    let done = false;
    const disconnected = workspace.disconnect().then(() => (done = true));
    await settle();
    expect(done).toBe(false);
    open();
    await disconnected;
    expect(workspace.task(listIdOf(workspace, 'Work'), 'm')!.title).toBe('buy milk');
  });

  it('a failed start never syncs over the empty store: connect refuses after it, and a connect made before it fails runs no pass', async () => {
    /** Records whose first scans reject (the device store couldn't be read at launch). */
    class Unreadable extends MemorySyncStore {
      failing = true;
      override async scan<T>(prefix: string, options?: Parameters<MemorySyncStore['scan']>[1]) {
        if (this.failing) throw new Error('disk');
        return super.scan<T>(prefix, options);
      }
    }
    const make = () => new Workspace({ records: new Unreadable(), meta: new LocalMeta(new MemoryKeyValueStore()) });

    const failed = make();
    await expect(failed.start()).rejects.toThrow();
    const late = demo({ m: 'buy milk' });
    expect(() => failed.connect(late.adapter)).toThrow();
    expect(failed.backend).toBeUndefined();
    failed.dispose();

    const early = make();
    const starting = early.start();
    const server = demo({ m: 'buy milk' });
    early.connect(server.adapter);
    await expect(starting).rejects.toThrow();
    await early.sync({ full: true });
    await settle(600_000);
    expect(server.passes).not.toHaveBeenCalled();
    expect(early.store.getState().tables.tasks.size).toBe(0);
    early.dispose();
  });
});
