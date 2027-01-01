import { createDemoAdapter } from '../backends/demo';
import type { BackendAdapter } from '../backends/types';
import { MemoryDeckServer } from '../deck/memoryServer';
import { SyncEngine } from '../engine/engine';
import { AuthError, HttpError, OfflineError } from '../errors';
import { MemoryListCollections } from '../demo/collections';
import { LocalMeta, MemoryKeyValueStore } from '../local';
import { MemoryTodoStore } from '../memoryStore';
import { deleteTasks, updateTask } from '../store/lists';
import { makeWorkspace } from '../store/__tests__/fixtures';
import { conflictId } from '../sync/conflicts';
import { MemorySyncStore } from '../sync/store';
import { Workspace } from '../workspace';
import { listEntry, todoIcs, eventIcs } from './helpers/caldav';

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

  it('routes the device store\'s storage issues: read, told and discarded through the workspace', async () => {
    const records = new MemorySyncStore();
    await records.batch([{ key: 'cards/bad', value: { data: { id: 'bad' } } }]);
    const workspace = new Workspace({ records, meta: new LocalMeta(new MemoryKeyValueStore()) });
    await workspace.start();
    expect(workspace.storageIssues()).toEqual([expect.objectContaining({ kind: 'unreadable', count: 1 })]);
    const told = jest.fn();
    const off = workspace.subscribeStorage(told);
    await workspace.discardUnreadable();
    expect(workspace.storageIssues()).toEqual([]);
    expect(told).toHaveBeenCalledTimes(1);
    off();
    workspace.dispose();
  });

  it('a demo server reset shows beside the store\'s own issues until it is dismissed', async () => {
    const records = new MemorySyncStore();
    await records.batch([{ key: 'cards/bad', value: { data: { id: 'bad' } } }]);
    const workspace = new Workspace({ records, meta: new LocalMeta(new MemoryKeyValueStore()) });
    await workspace.start();
    const told = jest.fn();
    const off = workspace.subscribeStorage(told);
    workspace.noteReset();
    expect(told).toHaveBeenCalledTimes(1);
    const issues = workspace.storageIssues();
    expect(issues).toEqual([
      { kind: 'unreadable', count: 1, message: "1 saved item couldn't be read on this iPhone." },
      { kind: 'reset', count: 1, message: 'The demo server couldn’t be restored and was reset.' },
    ]);
    // The same array until it changes (for useSyncExternalStore).
    expect(workspace.storageIssues()).toBe(issues);
    // Discarding the unreadable records leaves the reset; dismissing it clears it.
    await workspace.discardUnreadable();
    expect(workspace.storageIssues()).toEqual([expect.objectContaining({ kind: 'reset' })]);
    workspace.dismissReset();
    expect(workspace.storageIssues()).toEqual([]);
    expect(told).toHaveBeenCalledTimes(3);
    off();
    workspace.noteReset();
    expect(told).toHaveBeenCalledTimes(3);
    workspace.dispose();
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

  it('editTag renames every label of a board that shares the tag\'s key, merging them into one', async () => {
    const { workspace, ids } = await makeWorkspace({
      boards: [{
        title: 'B',
        columns: [{ title: 'C', cards: [{ title: 'first' }, { title: 'second' }, { title: 'both' }] }],
        labels: [{ title: 'Urgent', color: '111111' }, { title: 'urgent', color: '222222' }],
      }],
    });
    workspace.store.transact((tx) => {
      for (const [card, labelIds] of [['first', [ids.Urgent]], ['second', [ids.urgent]], ['both', [ids.Urgent, ids.urgent]]] as const) {
        const row = tx.get('cards', ids[card])!;
        tx.put('cards', ids[card], { ...row.data, labelIds: [...labelIds] });
      }
    });
    // (Counted: the cards whose tags changed; a renamed label keeps its id on "first".)
    expect(workspace.editTag('urgent', 'Soon')).toEqual({ changed: 2 });
    const s = workspace.store.getState();
    const labels = s.index.labelsByBoard.get(ids.B)!;
    expect(labels.map((l) => l.title)).toEqual(['Soon']);
    for (const card of ['first', 'second', 'both']) expect(s.tables.cards.get(ids[card])!.data.labelIds).toEqual([labels[0].id]);
  });

  it('editTag with null removes every label of a board that shares the tag\'s key', async () => {
    const { workspace, ids } = await makeWorkspace({
      boards: [{
        title: 'B',
        columns: [{ title: 'C', cards: [{ title: 'k' }] }],
        labels: [{ title: 'Urgent', color: '111111' }, { title: 'urgent', color: '222222' }, { title: 'Other', color: '333333' }],
      }],
    });
    workspace.store.transact((tx) => {
      const row = tx.get('cards', ids.k)!;
      tx.put('cards', ids.k, { ...row.data, labelIds: [ids.Urgent, ids.urgent, ids.Other] });
    });
    expect(workspace.editTag('URGENT', null)).toEqual({ changed: 1 });
    const s = workspace.store.getState();
    expect(s.index.labelsByBoard.get(ids.B)!.map((l) => l.title)).toEqual(['Other']);
    expect(s.tables.cards.get(ids.k)!.data.labelIds).toEqual([ids.Other]);
  });

  it('renaming a tag everywhere skips boards without manage rights', async () => {
    const { workspace, ids } = await makeWorkspace({
      boards: [
        { title: 'Mine', columns: [{ title: 'C1', cards: [{ title: 'a' }] }], labels: [{ title: 'Urgent', color: '111111' }] },
        { title: 'Shared', columns: [{ title: 'C2', cards: [{ title: 'b' }] }], labels: [{ title: 'urgent', color: '222222' }] },
      ],
    });
    workspace.store.transact((tx) => {
      const shared = tx.get('boards', ids.Shared)!;
      tx.put('boards', ids.Shared, { ...shared.data, canManage: false });
      for (const [card, label] of [['a', ids.Urgent], ['b', ids.urgent]] as const) {
        const row = tx.get('cards', ids[card])!;
        tx.put('cards', ids[card], { ...row.data, labelIds: [label] });
      }
    });
    workspace.editTag('Urgent', 'Soon');
    const s = workspace.store.getState();
    expect(s.tables.labels.get(ids.Urgent)!.data.title).toBe('Soon');
    expect(s.tables.labels.get(ids.urgent)!.data.title).toBe('urgent');
    expect(s.tables.cards.get(ids.b)!.data.labelIds).toEqual([ids.urgent]);
    workspace.editTag('Soon', null);
    expect(workspace.store.getState().tables.labels.has(ids.urgent)).toBe(true);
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

  it('start loads LocalMeta so groups are there on the first read', async () => {
    const records = new MemorySyncStore();
    const kv = new MemoryKeyValueStore();
    // An earlier run: a list and a board with their device metadata.
    const { workspace: first, ids } = await makeWorkspace({ lists: [{ name: 'A' }], boards: [{ title: 'P' }] }, { records, meta: new LocalMeta(kv) });
    const groups = [{ id: 'g', name: 'G', listIds: [ids.A] }];
    const smart = [{ id: 's', name: 'S', icon: 'star', color: '#000000', filter: { includeCompleted: false } }];
    await first.meta.setGroups(groups);
    await first.meta.setSmartLists(smart);
    await first.meta.setListPrefs(ids.A, { sort: 'due', showCompleted: true });
    await first.meta.setBoardPrefs(ids.P, { view: 'columns' });
    await kv.set(`icon:${ids.A}`, JSON.stringify({ version: 1, value: 'star' }));
    await first.persisted();
    first.dispose();

    const meta = new LocalMeta(kv);
    const second = new Workspace({ records, meta });
    expect(meta.groups()).toBeUndefined();
    await second.start();
    expect(meta.groups()).toEqual(groups);
    expect(meta.smartLists()).toEqual(smart);
    expect(meta.listPrefs(ids.A)).toEqual({ sort: 'due', showCompleted: true });
    expect(meta.boardPrefs(ids.P)).toEqual({ view: 'columns' });
    expect(meta.icon(ids.A)).toBe('star');
    // Loaded: what has nothing stored reads as nothing, with no wait.
    expect(meta.listPrefs('later')).toBeNull();
    expect(meta.boardPrefs('later')).toBeNull();
    expect(meta.icon('later')).toBeNull();
    second.dispose();
  });

  it('device metadata that cannot be read never fails start; its reads stay asynchronous', async () => {
    const kv = new MemoryKeyValueStore();
    jest.spyOn(kv, 'get').mockRejectedValue(new Error('disk'));
    const log = jest.fn();
    const meta = new LocalMeta(kv);
    const workspace = new Workspace({ records: new MemorySyncStore(), meta, log });
    await expect(workspace.start()).resolves.toBeUndefined();
    expect(meta.groups()).toBeUndefined();
    expect(log).toHaveBeenCalledWith('meta: loading failed: error');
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
  const lists = new MemoryListCollections([WORK], (url) => todos.addList(url), (url) => todos.removeList(url));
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

  describe('a list that also holds an event (#56)', () => {
    const TEXT = {
      delete: 'This list also holds events or journal entries. Deleting it would delete them too, so it stays where it is.',
      move: 'This list also holds events or journal entries. Moving it would delete them too, so it stays where it is.',
    };
    async function mixed(event = true) {
      const { workspace } = await makeWorkspace();
      const server = demo({ m: 'buy milk' });
      if (event) server.todos.seed('ev', eventIcs('ev'), WORK.url);
      const network = { online: true };
      server.todos.network = network;
      server.lists.network = network;
      await workspace.connect(server.adapter);
      await settle();
      const id = listIdOf(workspace, 'Work');
      await workspace.meta.setGroups([{ id: 'g', name: 'G', listIds: [id] }]);
      return { workspace, server, network, id, live: () => !workspace.store.getState().tables.lists.get(id)?.sync?.deleted };
    }

    it('online: says at once why it can’t be deleted or moved, and changes nothing', async () => {
      const { workspace, id, live } = await mixed();
      expect(await workspace.deleteList(id)).toBe(TEXT.delete);
      expect(await workspace.checkMove('list', id)).toEqual({ refused: TEXT.move });
      await settle(1000);
      expect(live()).toBe(true);
      expect(workspace.conflicts.getSnapshot().conflicts).toEqual([]);
      workspace.dispose();
    });

    it('offline: it goes, and comes back in its group once the server is asked', async () => {
      const { workspace, server, network, id, live } = await mixed();
      network.online = false;
      expect(await workspace.checkMove('list', id)).toEqual({});
      expect(await workspace.deleteList(id)).toBeUndefined();
      expect(live()).toBe(false);
      network.online = true;
      await workspace.sync();
      await settle();
      expect(live()).toBe(true);
      expect(workspace.conflicts.getSnapshot().conflicts).toMatchObject([{ kind: 'readOnly', detail: { holdsOther: 'delete' } }]);
      expect((await workspace.meta.getGroups())[0].listIds).toEqual([id]);
      expect(server.lists.all()).toHaveLength(1);
      workspace.dispose();
    });

    it('a check that isn’t answered in time doesn’t hold the delete up', async () => {
      const { workspace, server, id, live } = await mixed();
      jest.spyOn(server.adapter.lists!, 'holdsOther').mockReturnValue(new Promise(() => undefined));
      const deleted = workspace.deleteList(id);
      await jest.advanceTimersByTimeAsync(7_999);
      expect(live()).toBe(true);
      await jest.advanceTimersByTimeAsync(1);
      expect(await deleted).toBeUndefined();
      expect(live()).toBe(false);
      workspace.dispose();
    });

    it('without events it goes, and leaves its group once the server deleted it', async () => {
      const { workspace, server, id } = await mixed(false);
      expect(await workspace.checkMove('list', id)).toEqual({});
      await workspace.deleteList(id);
      await workspace.sync();
      await settle();
      expect(server.lists.all()).toEqual([]);
      expect((await workspace.meta.getGroups())[0].listIds).toEqual([]);
      workspace.dispose();
    });
  });

  describe('what a board’s move to the device would delete (#55)', () => {
    async function withBoard() {
      const { workspace } = await makeWorkspace();
      const deck = new MemoryDeckServer();
      const remote = deck.addBoard({ title: 'Plans', color: '0082c9' });
      const old = deck.addCard(deck.addStack(remote, { title: 'To do', order: 0 }), { title: 'Old', archived: true });
      const network = { online: true };
      deck.network = network;
      const adapter = createDemoAdapter({ deck });
      await workspace.connect(adapter);
      await settle();
      const id = [...workspace.store.getState().tables.boards.keys()][0];
      return { workspace, deck, remote, old, network, adapter, id };
    }

    it('online: names it, and the move told of it goes without another question', async () => {
      const { workspace, deck, remote, old, id } = await withBoard();
      const check = await workspace.checkMove('board', id);
      expect(check).toEqual({ losses: [`archived:${old}`] });
      workspace.setLocation('board', id, null, check.losses);
      await workspace.sync();
      await settle();
      expect(workspace.conflicts.getSnapshot().conflicts).toEqual([]);
      expect(deck.board(remote)?.deletedAt).toBeGreaterThan(0);
      workspace.dispose();
    });

    it('offline, on an error and without an answer it isn’t known; the move then waits for the question', async () => {
      const { workspace, deck, remote, network, adapter, id } = await withBoard();
      const read = jest.spyOn(adapter.boards!, 'readLosses');
      read.mockRejectedValueOnce(new HttpError('x', 500));
      expect(await workspace.checkMove('board', id)).toEqual({ unknown: true });
      read.mockReturnValueOnce(new Promise(() => undefined));
      const late = workspace.checkMove('board', id);
      await jest.advanceTimersByTimeAsync(8_000);
      expect(await late).toEqual({ unknown: true });
      network.online = false;
      expect(await workspace.checkMove('board', id)).toEqual({ unknown: true });
      workspace.setLocation('board', id, null);
      network.online = true;
      await workspace.sync();
      await settle();
      expect(deck.board(remote)?.deletedAt).toBe(0);
      expect(workspace.conflicts.getSnapshot().conflicts).toMatchObject([{ kind: 'containerDeleteChanged', detail: { losses: [expect.any(String)] } }]);
      workspace.dispose();
    });

    it('a board not on the server yet has nothing to lose there', async () => {
      const { workspace, network } = await withBoard();
      network.online = false;
      expect(await workspace.checkMove('board', workspace.createBoard({ title: 'New', color: '0082c9' }))).toEqual({});
      workspace.dispose();
    });
  });

  it('connect pulls the demo lists into the store; a user edit triggers a pass (debounced) that sends it', async () => {
    const { workspace } = await makeWorkspace();
    const server = demo({ m: 'buy milk' });
    expect(workspace.backend).toBeUndefined();
    await workspace.connect(server.adapter);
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

  it('quietly holds the store\'s and the conflicts\' listeners until it settles, also when it rejects', async () => {
    const { workspace } = await makeWorkspace();
    const rows = jest.fn();
    const conflicts = jest.fn();
    workspace.store.subscribe(rows);
    workspace.conflicts.subscribe(conflicts);
    const server = demo({ m: 'buy milk' });
    await workspace.quietly(async () => {
      await workspace.connect(server.adapter);
      await workspace.sync({ full: true });
      await workspace.conflicts.record({
        id: 'collections|x|readOnly', owner: { kind: 'collections' }, kind: 'readOnly',
        object: { type: 'list', key: 'x', title: 'X', where: '' }, options: [],
      });
      expect(workspace.task(listIdOf(workspace, 'Work'), 'm')?.title).toBe('buy milk');
      expect(rows).not.toHaveBeenCalled();
      expect(conflicts).not.toHaveBeenCalled();
    });
    expect(rows).toHaveBeenCalledTimes(1);
    expect(conflicts).toHaveBeenCalledTimes(1);
    await expect(workspace.quietly(async () => {
      rename(workspace, listIdOf(workspace, 'Work'), 'm', 'buy oat milk');
      throw new Error('failed');
    })).rejects.toThrow('failed');
    expect(rows).toHaveBeenCalledTimes(2);
    await workspace.disconnect();
  });

  it('a second connect throws; sync resolves at once with nothing connected', async () => {
    const { workspace } = await makeWorkspace();
    await expect(workspace.sync()).resolves.toBeUndefined();
    const server = demo();
    await workspace.connect(server.adapter);
    await expect(workspace.connect(demo().adapter)).rejects.toThrow();
    await workspace.disconnect();
  });

  it('engine transactions do not trigger passes', async () => {
    const { workspace } = await makeWorkspace();
    const edits = jest.fn();
    workspace.store.subscribeEdits(edits);
    const server = demo({ a: 'A', b: 'B' });
    await workspace.connect(server.adapter);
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
    await workspace.connect(server.adapter);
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
    await workspace.connect(server.adapter);
    await workspace.sync();
    const from = server.todos.calls.length;
    await workspace.sync();
    expect(server.todos.calls.slice(from)).toEqual([]);
    await workspace.disconnect();
  });

  it('a new list goes to the connected lists backend', async () => {
    const { workspace } = await makeWorkspace();
    const server = demo();
    await workspace.connect(server.adapter);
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
    await workspace.connect(boardsOnly);
    expect(workspace.backend).toEqual({ id: 'boards-only', label: 'Boards Only', lists: false, boards: true });
    const id = workspace.createList({ name: 'Errands', color: '#FF2D55' });
    expect(workspace.store.getState().tables.lists.get(id)!.sync).toBeUndefined();
    await workspace.disconnect();
  });

  describe('a new list or board with a location', () => {
    const create = (workspace: Workspace, kind: 'list' | 'board', location?: string | null) => {
      const id = kind === 'list' ? workspace.createList({ name: 'Errands', color: '#FF2D55', location })
        : workspace.createBoard({ title: 'Errands', color: 'ff2d55', location });
      return workspace.store.getState().tables[kind === 'list' ? 'lists' : 'boards'].get(id)!;
    };
    const both = () => {
      const todos = new MemoryTodoStore('memory://demo/work/');
      const lists = new MemoryListCollections([], (url) => todos.addList(url), (url) => todos.removeList(url));
      const deck = new MemoryDeckServer();
      return { lists, deck, adapter: createDemoAdapter({ lists, todos, deck }) };
    };

    it.each(['list', 'board'] as const)('on the device it is a plain device %s, and nothing is sent', async (kind) => {
      const { workspace } = await makeWorkspace();
      const server = both();
      await workspace.connect(server.adapter);
      await workspace.sync();
      const row = create(workspace, kind, null);
      expect(row.sync).toBeUndefined();
      expect(row.data).not.toHaveProperty('location');
      await workspace.sync({ full: true });
      expect(await server.lists.listTaskLists()).toEqual([]);
      expect([...server.deck.calls].filter((call) => !call.startsWith('GET'))).toEqual([]);
      await workspace.disconnect();
    });

    it.each(['list', 'board'] as const)('on the connected backend, chosen or not (%s)', async (kind) => {
      const { workspace } = await makeWorkspace();
      await workspace.connect(both().adapter);
      expect(create(workspace, kind, 'demo').sync).toEqual({ backend: 'demo' });
      expect(create(workspace, kind).sync).toEqual({ backend: 'demo' });
      expect(workspace.newLocation(kind)).toBe('demo');
      expect(workspace.newLocation(kind, null)).toBeNull();
      await workspace.disconnect();
    });

    it.each(['list', 'board'] as const)('on the device when the chosen backend is gone, was replaced or lacks the part (%s)', async (kind) => {
      const { workspace } = await makeWorkspace();
      expect(create(workspace, kind, 'demo').sync).toBeUndefined();
      const server = both();
      await workspace.connect({ ...server.adapter, id: 'other' });
      expect(create(workspace, kind, 'demo').sync).toBeUndefined();
      expect(create(workspace, kind).sync).toEqual({ backend: 'other' });
      await workspace.disconnect();
      await workspace.connect({ ...server.adapter, [kind === 'list' ? 'lists' : 'boards']: undefined });
      expect(create(workspace, kind, 'demo').sync).toBeUndefined();
      await workspace.disconnect();
    });
  });

  it('notices reach the list session', async () => {
    const { workspace } = await makeWorkspace();
    const server = demo({ p: { SUMMARY: 'Parent', ...DONE } });
    await workspace.connect(server.adapter);
    await workspace.sync();
    const id = listIdOf(workspace, 'Work');
    workspace.store.transact((tx) => void deleteTasks(tx, id, ['p'], 'clear'));
    server.todos.seed('k', todoIcs({ UID: 'k', SUMMARY: 'Kid', 'RELATED-TO;RELTYPE=PARENT': 'p', DTSTAMP: '20261201T090000Z' }), WORK.url);
    await workspace.sync();
    expect(workspace.listSession(id).getSnapshot().notice).toBe(`"Parent" has a new open subtask on the server, so it wasn't deleted.`);
    expect(server.writes()).toEqual([]);
    await workspace.disconnect();
  });

  it('a list session\'s notice made under quietly reaches its screen only once it settles', async () => {
    const { workspace } = await makeWorkspace();
    const server = demo({ m: 'buy milk' });
    await workspace.connect(server.adapter);
    await workspace.sync();
    const session = workspace.listSession(listIdOf(workspace, 'Work'));
    const told = jest.fn();
    session.subscribe(told);
    await workspace.quietly(async () => {
      session.note('Kept as a copy.');
      expect(told).not.toHaveBeenCalled();
    });
    expect(told).toHaveBeenCalledTimes(1);
    expect(session.getSnapshot().notice).toBe('Kept as a copy.');
    await workspace.disconnect();
  });

  it('a list removed by sync forgets its LocalMeta', async () => {
    const { workspace } = await makeWorkspace();
    const server = demo();
    await workspace.connect(server.adapter);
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

  it('a list removed by sync drops its cached session', async () => {
    const { workspace } = await makeWorkspace();
    const server = demo();
    await workspace.connect(server.adapter);
    await workspace.sync();
    const id = listIdOf(workspace, 'Work');
    const session = workspace.listSession(id);
    const dispose = jest.spyOn(session, 'dispose');
    await server.lists.deleteList(WORK.url);
    await workspace.sync();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(workspace.listSession(id)).not.toBe(session);
    await workspace.disconnect();
  });

  it('a list deleted elsewhere while it is shown keeps its session, which works again when the list is back', async () => {
    const { workspace } = await makeWorkspace();
    const server = demo({ m: 'buy milk' });
    await workspace.connect(server.adapter);
    await workspace.sync();
    const id = listIdOf(workspace, 'Work');
    const session = workspace.listSession(id);
    const told = jest.fn();
    const off = session.subscribe(told);
    server.lists.hidden.add(WORK.url);
    await workspace.sync();
    expect(workspace.existingListSession(id)).toBeUndefined();
    expect(session.getSnapshot()).toMatchObject({ gone: true, readOnly: true, ui: { tasks: {} } });
    told.mockClear();
    server.lists.hidden.delete(WORK.url);
    await workspace.sync();
    expect(told).toHaveBeenCalled();
    expect(workspace.existingListSession(id)).toBe(session);
    expect(session.getSnapshot().gone).toBeUndefined();
    expect(Object.values(session.getSnapshot().ui.tasks).map((task) => task.title)).toEqual(['buy milk']);
    expect(session.dispatch({ type: 'rename', uid: 'm', title: 'buy oat milk' })).toBe(true);
    await workspace.sync();
    expect((await server.todos.listTodos(WORK.url))[0].ics).toContain('buy oat milk');
    off();
    await workspace.disconnect();
  });

  it('a list deleted here while it is shown is not gone, also once the server has deleted it', async () => {
    const { workspace } = await makeWorkspace();
    const server = demo();
    await workspace.connect(server.adapter);
    await workspace.sync();
    const id = listIdOf(workspace, 'Work');
    const session = workspace.listSession(id);
    const seen: unknown[] = [];
    const off = session.subscribe(() => seen.push(session.getSnapshot().gone));
    await workspace.deleteList(id);
    await workspace.sync();
    expect(workspace.store.getState().tables.lists.has(id)).toBe(false);
    expect(seen.length).toBeGreaterThan(1);
    expect(seen.every((gone) => gone === undefined)).toBe(true);
    off();
    await workspace.disconnect();
  });

  it('a list that is gone lets its session go once its screen has closed', async () => {
    const { workspace } = await makeWorkspace();
    const server = demo();
    await workspace.connect(server.adapter);
    await workspace.sync();
    const id = listIdOf(workspace, 'Work');
    const session = workspace.listSession(id);
    const dispose = jest.spyOn(session, 'dispose');
    const off = [session.subscribe(() => {}), session.subscribe(() => {})];
    server.lists.hidden.add(WORK.url);
    await workspace.sync();
    off[0]();
    // The same screen subscribes again, as after a hot reload.
    off[1]();
    const last = session.subscribe(() => {});
    await settle();
    expect(dispose).not.toHaveBeenCalled();
    last();
    await settle();
    expect(dispose).toHaveBeenCalledTimes(1);
    server.lists.hidden.delete(WORK.url);
    await workspace.sync();
    expect(workspace.existingListSession(id)).not.toBe(session);
    await workspace.disconnect();
  });

  it('a list deleted here from its own screen lets its session go, one that is there keeps it', async () => {
    const { workspace, ids } = await makeWorkspace({ lists: [{ name: 'Mine' }, { name: 'Other' }] });
    const [mine, other] = [workspace.listSession(ids.Mine), workspace.listSession(ids.Other)];
    const [dispose, kept] = [jest.spyOn(mine, 'dispose'), jest.spyOn(other, 'dispose')];
    const off = [mine.subscribe(() => {}), other.subscribe(() => {})];
    await workspace.deleteList(ids.Mine);
    expect(dispose).not.toHaveBeenCalled();
    off.forEach((stop) => stop());
    await settle();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(kept).not.toHaveBeenCalled();
    expect(workspace.listSession(ids.Other)).toBe(other);
  });

  it('a board that is gone lets its session go once its screen has closed', async () => {
    const { workspace } = await makeWorkspace();
    const server = deckDemo();
    await workspace.connect(server.adapter);
    await workspace.sync();
    const board = idWhere(workspace.store.getState().tables.boards, (b) => b.title === 'Plans');
    const session = workspace.boardSession(board);
    const dispose = jest.spyOn(session, 'dispose');
    const off = session.subscribe(() => {});
    await server.adapter.boards!.removeBoard({ id: server.board });
    await workspace.sync();
    expect(workspace.goneBoardSession(board)).toBe(session);
    off();
    await settle();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(workspace.boardSession(board)).not.toBe(session);
    await workspace.disconnect();
  });

  it('the scheduler uses the workspace timers', async () => {
    const delays: number[] = [];
    const timers = {
      set(fn: () => void, ms: number) {
        delays.push(ms);
        const handle = setTimeout(fn, ms);
        return () => clearTimeout(handle);
      },
    };
    const { workspace } = await makeWorkspace({}, { timers });
    const server = demo({ m: 'buy milk' });
    await workspace.connect(server.adapter);
    await workspace.sync();
    const id = listIdOf(workspace, 'Work');
    await settle(10_000);
    delays.length = 0;
    rename(workspace, id, 'm', 'buy oat milk');
    // The edit's debounce.
    expect(delays).toContain(300);
    server.passes.mockClear();
    await settle(300);
    expect(server.passes).toHaveBeenCalledTimes(1);
    await workspace.disconnect();
  });

  it('connect during an unfinished disconnect waits for it; one engine runs', async () => {
    const { workspace } = await makeWorkspace();
    const server = demo({ m: 'buy milk' });
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    server.todos.beforeRequest = (call) => (call === 'REPORT' ? gate : undefined);
    await workspace.connect(server.adapter);
    await settle();
    const attach = jest.spyOn(SyncEngine.prototype, 'attach');
    const dispose = jest.spyOn(SyncEngine.prototype, 'dispose');
    const disconnected = workspace.disconnect();
    let connected = false;
    const connecting = workspace.connect(server.adapter).then(() => (connected = true));
    await settle();
    expect(connected).toBe(false);
    expect(workspace.backend).toBeUndefined();
    expect(attach).not.toHaveBeenCalled();
    server.todos.beforeRequest = undefined;
    open();
    await disconnected;
    await connecting;
    expect(workspace.backend?.id).toBe('demo');
    // The old engine let go before the new one attached.
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(attach).toHaveBeenCalledTimes(1);
    expect(dispose.mock.invocationCallOrder[0]).toBeLessThan(attach.mock.invocationCallOrder[0]);
    await workspace.sync();
    expect(workspace.task(listIdOf(workspace, 'Work'), 'm')!.title).toBe('buy milk');
    attach.mockRestore();
    dispose.mockRestore();
    await workspace.disconnect();
  });

  it('a disconnect asked while a connect waits wins: the connect rejects and nothing is connected', async () => {
    const { workspace } = await makeWorkspace();
    const server = demo();
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    server.todos.beforeRequest = (call) => (call === 'REPORT' ? gate : undefined);
    await workspace.connect(server.adapter);
    await settle();
    const first = workspace.disconnect();
    const connecting = workspace.connect(server.adapter);
    const second = workspace.disconnect();
    open();
    await first;
    await second;
    await expect(connecting).rejects.toThrow();
    expect(workspace.backend).toBeUndefined();
  });

  it('foreground runs a full pass after five minutes', async () => {
    let time = Date.parse('2026-12-24T10:00:00Z');
    const { workspace } = await makeWorkspace({}, { now: () => new Date(time).toISOString() });
    // Nothing connected: nothing to do.
    workspace.foreground();
    const server = demo();
    await workspace.connect(server.adapter);
    await settle();
    const runs = jest.spyOn(SyncEngine.prototype, 'run');
    time += 60_000;
    workspace.foreground();
    await settle();
    time += 5 * 60_000;
    workspace.foreground();
    await settle();
    expect(runs.mock.calls.map(([options]) => options.full)).toEqual([false, true]);
    runs.mockRestore();
    await workspace.disconnect();
  });

  it.each(['before the answer', 'while an answer is read'])('five passes without any answer (%s) leave no issue, count nothing and aren’t a full pass', async (when) => {
    let time = Date.parse('2026-12-24T10:00:00Z');
    const { workspace } = await makeWorkspace({}, { now: () => new Date(time).toISOString() });
    const server = demo({ m: 'buy milk' });
    await workspace.connect(server.adapter);
    await settle();
    const id = listIdOf(workspace, 'Work');
    // As expo/fetch throws it on Android: a FetchError, or without its prefix once the body is read.
    const lost = new Error(`${when === 'before the answer' ? 'fetch failed: ' : ''}java.net.SocketException: Software caused connection abort`);
    const listing = jest.spyOn(server.lists, 'listTaskLists').mockRejectedValue(lost);
    server.todos.calls.length = 0;
    rename(workspace, id, 'm', 'buy oat milk');
    time += 6 * 60_000;
    for (let i = 0; i < 5; i++) await workspace.sync({ full: true });
    expect(listing).toHaveBeenCalledTimes(5);
    expect(server.todos.calls).toEqual([]);
    expect(workspace.conflicts.getSnapshot().conflicts).toEqual([]);
    expect(workspace.store.getState().tables.tasks.get(`${id}/m`)?.sync?.attempts).toBeUndefined();
    expect(workspace.status.offline).toBe(true);

    listing.mockRestore();
    const runs = jest.spyOn(SyncEngine.prototype, 'run');
    workspace.foreground();
    await settle();
    expect(runs.mock.calls.map(([options]) => options.full)).toEqual([true]); // the failed ones didn't count as full
    expect(workspace.status.offline).toBe(false);
    expect(server.todos.objects.get(server.url('m'))!.ics).toContain('SUMMARY:buy oat milk');
    runs.mockRestore();
    await workspace.disconnect();
  });

  it('status reports offline and auth from the scheduler', async () => {
    const { workspace } = await makeWorkspace();
    expect(workspace.status).toEqual({ offline: false, auth: false });
    const listener = jest.fn();
    workspace.subscribeStatus(listener);
    const server = demo();
    await workspace.connect(server.adapter);
    expect(workspace.status).toEqual({ backend: { id: 'demo', label: 'Demo Server' }, offline: false, auth: false });
    expect(listener).toHaveBeenCalled();
    await workspace.sync();
    // The same snapshot while nothing changed (for useSyncExternalStore).
    const settled = workspace.status;
    await workspace.sync();
    expect(workspace.status).toBe(settled);

    listener.mockClear();
    server.passes.mockRejectedValueOnce(new OfflineError());
    await workspace.sync();
    expect(workspace.status).toMatchObject({ offline: true, auth: false });
    expect(listener).toHaveBeenCalled();

    server.passes.mockRejectedValueOnce(new AuthError());
    await workspace.sync();
    expect(workspace.status).toMatchObject({ offline: false, auth: true });

    // Sync pauses quietly until Sign In Again connects anew.
    server.passes.mockClear();
    await workspace.sync();
    expect(server.passes).not.toHaveBeenCalled();
    expect(workspace.status).toMatchObject({ offline: false, auth: true });

    listener.mockClear();
    await workspace.disconnect();
    expect(workspace.status).toEqual({ offline: false, auth: false });
    expect(listener).toHaveBeenCalled();
  });

  it('conflicts are hydrated by start and resolved after a restart; a resolution starts a pass', async () => {
    const records = new MemorySyncStore();
    const meta = new LocalMeta(new MemoryKeyValueStore());
    const server = demo({ m: 'buy milk' });
    const first = new Workspace({ records, meta });
    await first.start();
    await first.connect(server.adapter);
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
    await second.connect(server.adapter);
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
    await workspace.connect(server.adapter);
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

    await workspace.connect(server.adapter);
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
    await workspace.connect(server.adapter);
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
    await expect(failed.connect(late.adapter)).rejects.toThrow();
    expect(failed.backend).toBeUndefined();
    failed.dispose();

    const early = make();
    const starting = early.start();
    const server = demo({ m: 'buy milk' });
    const connecting = early.connect(server.adapter);
    await expect(starting).rejects.toThrow();
    await connecting;
    await early.sync({ full: true });
    await settle(600_000);
    expect(server.passes).not.toHaveBeenCalled();
    expect(early.store.getState().tables.tasks.size).toBe(0);
    early.dispose();
  });
});

/** The demo adapter over a memory Deck server holding "Plans" (To do: Draft, Other); `lists` adds the demo lists part. */
function deckDemo(options: { lists?: boolean } = {}) {
  const deck = new MemoryDeckServer();
  const board = deck.addBoard({ title: 'Plans', color: '0082c9' });
  const todo = deck.addStack(board, { title: 'To do', order: 0 });
  const draft = deck.addCard(todo, { title: 'Draft' });
  const other = deck.addCard(todo, { title: 'Other' });
  const listsPart = options.lists ? demo() : undefined;
  const adapter = listsPart ? createDemoAdapter({ lists: listsPart.lists, todos: listsPart.todos, deck }) : createDemoAdapter({ deck });
  /** The comment listings the device asked for since `from`, by server card id. */
  const listings = (from: number) =>
    deck.calls.slice(from).flatMap((call) => /^GET ocs:.*\/cards\/(\d+)\/comments/.exec(call)?.slice(1).map(Number) ?? []);
  return { deck, board, todo, draft, other, adapter, listings };
}

/** The local id of the row whose data matches. */
function idWhere<T>(rows: ReadonlyMap<string, { data: T }>, test: (data: T) => boolean): string {
  const found = [...rows].find(([, row]) => test(row.data));
  if (!found) throw new Error('No such row');
  return found[0];
}

describe('Workspace with a boards backend', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('connect pulls the demo boards into the store', async () => {
    const { workspace } = await makeWorkspace();
    const server = deckDemo();
    await workspace.connect(server.adapter);
    expect(workspace.backend).toEqual({ id: 'demo', label: 'Demo Server', lists: false, boards: true });
    await workspace.sync();
    const { tables, index } = workspace.store.getState();
    const board = idWhere(tables.boards, (b) => b.title === 'Plans');
    expect(tables.boards.get(board)!.sync?.backend).toBe('demo');
    const column = idWhere(tables.columns, (c) => c.title === 'To do');
    expect(tables.columns.get(column)!.data.boardId).toBe(board);
    expect(index.cardsByColumn.get(column)!.map((c) => c.title)).toEqual(['Draft', 'Other']);
    expect(tables.lists.size).toBe(0);
    await workspace.disconnect();
  });

  it('a new board goes to the connected boards backend; with a lists-only adapter it stays on the device', async () => {
    const { workspace } = await makeWorkspace();
    const server = deckDemo();
    await workspace.connect(server.adapter);
    await workspace.sync();
    const id = workspace.createBoard({ title: 'Trips', color: 'ff2d55' });
    expect(workspace.store.getState().tables.boards.get(id)!.sync).toEqual({ backend: 'demo' });
    await workspace.sync();
    expect([...server.deck.calls].filter((c) => c.startsWith('POST') && c.endsWith('/boards'))).toHaveLength(1);
    expect((workspace.store.getState().tables.boards.get(id)!.sync as { remote?: unknown }).remote).toBeDefined();
    await workspace.disconnect();

    const { workspace: other } = await makeWorkspace();
    await other.connect(demo().adapter);
    const kept = other.createBoard({ title: 'Trips', color: 'ff2d55' });
    expect(other.store.getState().tables.boards.get(kept)!.sync).toBeUndefined();
    await other.disconnect();
  });

  it('a boards-only adapter never touches lists, and a lists-only one never touches boards', async () => {
    const { workspace, ids } = await makeWorkspace({ lists: [{ name: 'Home', tasks: [{ title: 'milk' }] }], boards: [{ title: 'Local' }] });
    // Different ids, so a row either one claimed would show it.
    const server = deckDemo();
    await workspace.connect({ ...server.adapter, id: 'boards-only' });
    await workspace.sync({ full: true });
    expect(workspace.store.getState().tables.lists.get(ids.Home)!.sync).toBeUndefined();
    expect([...workspace.store.getState().tables.tasks.values()].every((r) => r.sync === undefined)).toBe(true);
    await workspace.disconnect();

    const boardTables = () => {
      const { boards, columns, cards, labels, comments } = workspace.store.getState().tables;
      return JSON.stringify([boards, columns, cards, labels, comments].map((table) => [...table]));
    };
    const before = boardTables();
    const lists = demo({ m: 'buy milk' });
    await workspace.connect({ ...lists.adapter, id: 'lists-only' });
    await workspace.sync({ full: true });
    expect(workspace.store.getState().tables.lists.size).toBeGreaterThan(1);
    // The board rows, synced before or local, are as they were: nothing of them goes to the lists-only backend.
    expect(boardTables()).toBe(before);
    const boards = [...workspace.store.getState().tables.boards.values()];
    expect(boards.find((b) => b.data.id === ids.Local)!.sync).toBeUndefined();
    expect(boards.filter((b) => b.sync).every((b) => b.sync!.backend === 'boards-only')).toBe(true);
    await workspace.disconnect();
  });

  it('watched cards\' comments are read every pass', async () => {
    const { workspace } = await makeWorkspace();
    const server = deckDemo();
    await workspace.connect(server.adapter);
    await workspace.sync();
    const other = idWhere(workspace.store.getState().tables.cards, (c) => c.title === 'Other');
    server.deck.addComment(server.other, { message: 'Hi', actorId: 'alice' });
    let from = server.deck.calls.length;
    await workspace.sync();
    expect(server.listings(from)).toEqual([]);

    const stop = workspace.watchComments(other);
    from = server.deck.calls.length;
    await workspace.sync();
    expect(server.listings(from)).toEqual([server.other]);
    expect(workspace.store.getState().index.commentsByCard.get(other)!.map((c) => c.message)).toEqual(['Hi']);

    // The watch survives a reconnect.
    await workspace.disconnect();
    await workspace.connect(server.adapter);
    await settle(); // the launch pass
    from = server.deck.calls.length;
    await workspace.sync();
    expect(server.listings(from)).toEqual([server.other]);

    stop();
    stop(); // a second call is harmless
    from = server.deck.calls.length;
    await workspace.sync();
    expect(server.listings(from)).toEqual([]);
    await workspace.disconnect();
  });

  it('a watch made before connecting holds once a backend is connected', async () => {
    const { workspace } = await makeWorkspace();
    const server = deckDemo();
    await workspace.connect(server.adapter);
    await workspace.sync();
    const other = idWhere(workspace.store.getState().tables.cards, (c) => c.title === 'Other');
    await workspace.disconnect();
    const stop = workspace.watchComments(other);
    await workspace.connect(server.adapter);
    await settle(); // the launch pass
    const from = server.deck.calls.length;
    await workspace.sync();
    expect(server.listings(from)).toEqual([server.other]);
    stop();
    await workspace.disconnect();
  });

  it('a card added between others reaches its place on the server in the edit\'s own pass (#38)', async () => {
    const { workspace } = await makeWorkspace();
    const server = deckDemo();
    await workspace.connect(server.adapter);
    await workspace.sync();
    const { tables } = workspace.store.getState();
    const board = idWhere(tables.boards, (b) => b.title === 'Plans');
    const column = idWhere(tables.columns, (c) => c.title === 'To do');
    const session = workspace.boardSession(board);
    // As the board screen adds a card under Draft: created at the end, then moved.
    const created = session.createCard(column, 'New');
    session.moveCard(created, column, 1);
    await settle(300); // the edit's debounced pass, and nothing after it
    const stacks = server.deck.serve({ api: 'rest', method: 'GET', path: `/boards/${server.board}/stacks` }) as { id: number; cards?: { title: string; order: number; id: number }[] }[];
    const cloud = [...(stacks.find((s) => s.id === server.todo)!.cards ?? [])].sort((a, b) => a.order - b.order || a.id - b.id).map((c) => c.title);
    expect(cloud).toEqual(['Draft', 'New', 'Other']);
    expect(workspace.store.getState().index.cardsByColumn.get(column)!.map((c) => c.title)).toEqual(['Draft', 'New', 'Other']);
    await workspace.disconnect();
  });

  it('a session\'s notice made under quietly reaches its screen only once it settles', async () => {
    const { workspace } = await makeWorkspace();
    const server = deckDemo();
    await workspace.connect(server.adapter);
    await workspace.sync();
    const board = idWhere(workspace.store.getState().tables.boards, (b) => b.title === 'Plans');
    const session = workspace.boardSession(board);
    const told = jest.fn();
    session.subscribe(told);
    await workspace.quietly(async () => {
      session.note('Kept as a copy.');
      expect(told).not.toHaveBeenCalled();
    });
    expect(told).toHaveBeenCalledTimes(1);
    expect(session.getSnapshot().notice).toBe('Kept as a copy.');
    // Outside a hold it is told at once.
    session.note('Again.');
    expect(told).toHaveBeenCalledTimes(2);
    await workspace.disconnect();
  });

  it('a board notice reaches its session', async () => {
    const { workspace } = await makeWorkspace();
    const server = deckDemo();
    await workspace.connect(server.adapter);
    await workspace.sync();
    const { tables } = workspace.store.getState();
    const board = idWhere(tables.boards, (b) => b.title === 'Plans');
    const draft = idWhere(tables.cards, (c) => c.title === 'Draft');
    workspace.boardSession(board).updateCard(draft, { description: 'Mine text' });
    server.deck.tamper(server.draft, { description: 'Cloud text' });
    await workspace.sync();
    expect(workspace.boardSession(board).getSnapshot().notice)
      .toBe('"Draft" changed here and in the cloud in ways that can’t be merged. Yours is now "Draft (copy)".');
    await workspace.disconnect();
  });

  it('a board removed by sync drops its cached session', async () => {
    const { workspace } = await makeWorkspace();
    const server = deckDemo();
    await workspace.connect(server.adapter);
    await workspace.sync();
    const board = idWhere(workspace.store.getState().tables.boards, (b) => b.title === 'Plans');
    const session = workspace.boardSession(board);
    const dispose = jest.spyOn(session, 'dispose');
    await server.adapter.boards!.removeBoard({ id: server.board });
    await workspace.sync();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(workspace.boardSession(board)).not.toBe(session);
    await workspace.disconnect();
  });

  it('a board deleted elsewhere while it is shown keeps its session, which works again when the board is back', async () => {
    const { workspace } = await makeWorkspace();
    const server = deckDemo();
    await workspace.connect(server.adapter);
    await workspace.sync();
    const board = idWhere(workspace.store.getState().tables.boards, (b) => b.title === 'Plans');
    const session = workspace.boardSession(board);
    expect(workspace.goneBoardSession(board)).toBeUndefined();
    const off = session.subscribe(() => {});
    const listing = jest.spyOn(server.adapter.boards!, 'listContainers').mockResolvedValueOnce([]);
    await workspace.sync({ full: true });
    listing.mockRestore();
    expect(workspace.existingBoardSession(board)).toBeUndefined();
    expect(workspace.goneBoardSession(board)).toBe(session);
    expect(session.getSnapshot()).toMatchObject({ gone: true, removed: 'deleted', columns: [], board: { title: 'Plans' } });
    await workspace.sync({ full: true });
    expect(workspace.goneBoardSession(board)).toBeUndefined();
    expect(workspace.existingBoardSession(board)).toBe(session);
    expect(session.getSnapshot().columns.map((c) => c.cards.map((card) => card.title))).toEqual([['Draft', 'Other']]);
    off();
    await workspace.disconnect();
  });

  it('a board removed by sync forgets its LocalMeta', async () => {
    const { workspace } = await makeWorkspace();
    const server = deckDemo();
    await workspace.connect(server.adapter);
    await workspace.sync();
    const board = idWhere(workspace.store.getState().tables.boards, (b) => b.title === 'Plans');
    await workspace.meta.setBoardPrefs(board, { view: 'columns' });
    await server.adapter.boards!.removeBoard({ id: server.board });
    await workspace.sync();
    expect(workspace.store.getState().tables.boards.has(board)).toBe(false);
    await settle();
    expect(await workspace.meta.getBoardPrefs(board)).toBeNull();
    await workspace.disconnect();
  });
});

describe('Workspace locations', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const DEVICE = { id: null, label: 'On This iPhone' };

  it('offer the device, and the connected backend for the parts it has', async () => {
    const { workspace } = await makeWorkspace();
    expect(workspace.locations('list')).toEqual([DEVICE]);
    expect(workspace.locations('board')).toEqual([DEVICE]);
    const server = demo();
    await workspace.connect(server.adapter);
    expect(workspace.locations('list')).toEqual([DEVICE, { id: 'demo', label: 'Demo Server' }]);
    expect(workspace.locations('board')).toEqual([DEVICE]);
    await workspace.disconnect();
    expect(workspace.locations('list')).toEqual([DEVICE]);

    const boards = deckDemo();
    await workspace.connect(boards.adapter);
    expect(workspace.locations('list')).toEqual([DEVICE]);
    expect(workspace.locations('board')).toEqual([DEVICE, { id: 'demo', label: 'Demo Server' }]);
    await workspace.disconnect();
  });

  it('a board has its backend\'s features; on the device, or while its backend is not connected, every one', async () => {
    const { workspace, ids } = await makeWorkspace({ boards: [{ title: 'Trips' }] });
    const ALL = { comments: true, labels: true, doneColumns: true };
    expect(workspace.boardSupports(ids.Trips)).toEqual(ALL);
    const server = deckDemo();
    const boards = server.adapter.boards!;
    await workspace.connect({ ...server.adapter, boards: { ...boards, supports: { ...boards.supports, comments: false } } });
    // Still on the device.
    expect(workspace.boardSupports(ids.Trips)).toEqual(ALL);
    workspace.setLocation('board', ids.Trips, 'demo');
    expect(workspace.boardSupports(ids.Trips)).toEqual({ ...ALL, comments: false });
    await workspace.disconnect();
    expect(workspace.boardSupports(ids.Trips)).toEqual(ALL);
    // A backend that says it stores comments but lacks a comment call keeps them on the device.
    const { listComments: _list, ...partial } = boards;
    await workspace.connect({ ...server.adapter, boards: partial });
    expect(workspace.boardSupports(ids.Trips).comments).toBe(false);
    await workspace.disconnect();
    await workspace.connect(server.adapter);
    expect(workspace.boardSupports(ids.Trips)).toEqual(ALL);
    expect(workspace.boardSupports('unknown')).toEqual(ALL);
    await workspace.disconnect();
  });

  it('a device list moved to the backend is sent with its tasks; moved back it leaves the server', async () => {
    const { workspace, ids } = await makeWorkspace({ lists: [{ name: 'Errands', tasks: [{ title: 'stamps' }] }] });
    const server = demo();
    await workspace.connect(server.adapter);
    await workspace.sync();
    workspace.setLocation('list', ids.Errands, 'demo');
    // Recorded at once.
    expect(workspace.store.getState().tables.lists.get(ids.Errands)!.sync).toEqual({ backend: 'demo' });
    await workspace.sync();
    const names = async () => (await server.lists.listTaskLists()).map((l) => l.displayName);
    expect(await names()).toContain('Errands');
    expect(server.todos.calls.filter((c) => c.startsWith('PUT-new'))).toHaveLength(1);

    workspace.setLocation('list', ids.Errands, null);
    expect(workspace.store.getState().tables.lists.get(ids.Errands)!.sync?.relocating).toEqual({ from: 'demo', to: null });
    await workspace.sync();
    expect(await names()).not.toContain('Errands');
    const row = workspace.store.getState().tables.lists.get(ids.Errands)!;
    expect(row.sync).toBeUndefined();
    expect(Object.values(workspace.store.getState().index.tasksByList.get(ids.Errands)!).map((t) => t.title)).toEqual(['stamps']);
    await workspace.disconnect();
  });

  it('a device board moved to the backend is sent', async () => {
    const { workspace, ids } = await makeWorkspace({ boards: [{ title: 'Trips', columns: [{ title: 'Ideas', cards: [{ title: 'Rome' }] }] }] });
    const server = deckDemo();
    await workspace.connect(server.adapter);
    await workspace.sync();
    workspace.setLocation('board', ids.Trips, 'demo');
    expect(workspace.store.getState().tables.boards.get(ids.Trips)!.sync).toEqual({ backend: 'demo' });
    await workspace.sync();
    expect(server.deck.calls.filter((c) => c.startsWith('POST'))).toHaveLength(3);
    await workspace.disconnect();
  });

  it('refuse a backend that is not connected or lacks the part', async () => {
    const { workspace, ids } = await makeWorkspace({ lists: [{ name: 'Errands' }], boards: [{ title: 'Trips' }] });
    expect(() => workspace.setLocation('list', ids.Errands, 'demo')).toThrow();
    await workspace.connect(demo().adapter);
    expect(() => workspace.setLocation('board', ids.Trips, 'demo')).toThrow();
    expect(() => workspace.setLocation('list', ids.Errands, 'other')).toThrow();
    expect(workspace.store.getState().tables.lists.get(ids.Errands)!.sync).toBeUndefined();
    await workspace.disconnect();
  });
});
