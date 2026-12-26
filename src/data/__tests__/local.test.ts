import { cachedKey, LocalMeta, MemoryKeyValueStore, type SmartListDefinition } from '../local';

const store = new MemoryKeyValueStore();
const meta = new LocalMeta(store);

/** A list icon kept on the device (nothing in the app writes one now; `getIcon` reads it as a fallback). */
const keepIcon = (kv: MemoryKeyValueStore, listId: string, icon: string) => kv.set(`icon:${listId}`, JSON.stringify({ version: 1, value: icon }));

it('persists groups and filters as independent snapshots', async () => {
  const groups = [{ id: 'g', name: 'Group', listIds: ['b', 'a'] }];
  const smart: SmartListDefinition[] = [{
    id: 's', name: 'Smart', icon: 'star', color: '#000000',
    filter: { tags: { mode: 'all', values: ['a'] }, date: { kind: 'today' },
      listIds: ['a'], includeCompleted: false },
  }];
  await meta.setGroups(groups);
  await meta.setSmartLists(smart);
  const reopened = new LocalMeta(store);
  expect(await reopened.getSmartLists()).toEqual(smart);
  expect(await reopened.getGroups()).toEqual(groups);
  groups[0].listIds.reverse();
  expect(await meta.getGroups()).not.toEqual(groups);
});

it('isolates prefs and icons by list and board', async () => {
  await meta.setListPrefs('a', { sort: 'due', showCompleted: true });
  await meta.setBoardPrefs('b1', { view: 'columns', currentColumnId: 'c2' });
  await keepIcon(store, 'a', 'star');
  expect(await meta.getListPrefs('a')).toEqual({ sort: 'due', showCompleted: true });
  expect(await meta.getBoardPrefs('b1')).toEqual({ view: 'columns', currentColumnId: 'c2' });
  expect(await meta.getIcon('a')).toBe('star');
  expect(await meta.getListPrefs('b')).toBeNull();
  expect(await meta.getBoardPrefs('b2')).toBeNull();
  expect(await meta.getIcon('b')).toBeNull();
});

it('versions each entry and ignores broken or unknown envelopes', async () => {
  const kv = new MemoryKeyValueStore();
  const local = new LocalMeta(kv);
  await local.setGroups([]);
  expect(JSON.parse((await kv.get('groups'))!)).toEqual({ version: 1, value: [] });
  for (const raw of ['{', '{"version":2,"value":[1]}']) {
    await kv.set('groups', raw);
    expect(await local.getGroups()).toEqual([]);
  }
});

it('removes only the deleted list and board keys', async () => {
  const kv = new MemoryKeyValueStore();
  const local = new LocalMeta(kv);
  await local.setListPrefs('a', { sort: 'due', showCompleted: true });
  await keepIcon(kv, 'a', 'star');
  await keepIcon(kv, 'b', 'heart');
  await local.setBoardPrefs('b1', { view: 'columns' });
  await local.setBoardPrefs('b2', { view: 'list' });
  await local.forgetList('a');
  await local.forgetBoard('b1');
  for (const key of ['list:a', 'icon:a', 'board:b1']) {
    expect(await kv.get(key)).toBeNull();
  }
  expect(await local.getIcon('b')).toBe('heart');
  expect(await local.getBoardPrefs('b2')).toEqual({ view: 'list' });
});

it('removeList forgets the icon and the preferences and leaves its group (positions kept)', async () => {
  const kv = new MemoryKeyValueStore();
  const local = new LocalMeta(kv);
  await keepIcon(kv, 'a', 'star');
  await local.setListPrefs('a', { sort: 'due', showCompleted: true });
  const groups = [{ id: 'g', name: 'G', listIds: ['x', 'a'], position: 2 }, { id: 'h', name: 'H', listIds: ['y'] }];
  await local.setGroups(groups);
  await local.removeList('a');
  expect(await local.getIcon('a')).toBeNull();
  expect(await local.getListPrefs('a')).toBeNull();
  expect(await local.getGroups()).toEqual([{ id: 'g', name: 'G', listIds: ['x'], position: 2 }, groups[1]]);
});

it('group writes of every LocalMeta on one store run in order (no lost read-modify-write)', async () => {
  const kv = new MemoryKeyValueStore();
  const home = new LocalMeta(kv);
  const account = new LocalMeta(kv);
  await home.setGroups([{ id: 'g', name: 'G', listIds: ['a', 'b'] }]);
  // The account store forgets 'a' while Home writes its new layout.
  const removed = account.removeList('a');
  const placed = home.setGroups([{ id: 'g', name: 'G', listIds: ['b'], position: 1 } as never]);
  await Promise.all([removed, placed]);
  expect(await home.getGroups()).toEqual([{ id: 'g', name: 'G', listIds: ['b'], position: 1 }]);
  // A read-modify-write sees every write queued before it.
  const later = home.setGroups([{ id: 'h', name: 'H', listIds: ['a', 'c'] }]);
  const updated = account.updateGroups(groups => groups.map(g => ({ ...g, listIds: g.listIds.filter(id => id !== 'a') })));
  await Promise.all([later, updated]);
  expect(await home.getGroups()).toEqual([{ id: 'h', name: 'H', listIds: ['c'] }]);
});

it('noteTagsUsed keeps 10 most recent, case-insensitively unique', async () => {
  const kv = new MemoryKeyValueStore();
  const local = new LocalMeta(kv);
  expect(await local.getRecentTags()).toEqual([]);
  await local.noteTagsUsed(['a', 'b', 'c']);
  expect(await local.getRecentTags()).toEqual(['c', 'b', 'a']);
  expect(await local.noteTagsUsed([' A ', ''])).toEqual([' A ', 'c', 'b']);
  await local.noteTagsUsed(['d', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'B']);
  const recent = await new LocalMeta(kv).getRecentTags();
  expect(recent).toEqual(['B', 'k', 'j', 'i', 'h', 'g', 'f', 'e', 'd', ' A ']);
  expect(JSON.parse((await kv.get('recentTags'))!)).toEqual({ version: 1, value: recent });
});

it('noteLabelsUsed keeps its own list of the 10 most recent labels; titles differing in case stay apart', async () => {
  const kv = new MemoryKeyValueStore();
  const local = new LocalMeta(kv);
  expect(await local.getRecentLabels()).toEqual([]);
  await local.noteTagsUsed(['tag']);
  await local.noteLabelsUsed(['Bug', 'bug', 'Docs']);
  expect(await local.getRecentLabels()).toEqual(['Docs', 'bug', 'Bug']);
  expect(await local.noteLabelsUsed(['Bug', ' '])).toEqual(['Bug', 'Docs', 'bug']);
  await local.noteLabelsUsed(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']);
  expect(await new LocalMeta(kv).getRecentLabels()).toEqual(['i', 'h', 'g', 'f', 'e', 'd', 'c', 'b', 'a', 'Bug']);
  // Task tags and Deck labels are separate lists.
  expect(await local.getRecentTags()).toEqual(['tag']);
  expect(JSON.parse((await kv.get('recentLabels'))!).version).toBe(1);
});

it('renameRecentTag renames or drops a tag in the recent tags and labels', async () => {
  const kv = new MemoryKeyValueStore();
  const local = new LocalMeta(kv);
  await local.noteTagsUsed(['home', 'Job', 'work']);
  await local.noteLabelsUsed(['Bug', 'WORK', 'work', 'Docs']);
  await local.renameRecentTag('Work', 'Office');
  expect(await local.getRecentTags()).toEqual(['Office', 'Job', 'home']);
  expect(await local.getRecentLabels()).toEqual(['Docs', 'Office', 'Bug']);
  // A rename onto a recent tag keeps one copy: the more recent one, with its spelling (a merge).
  await local.renameRecentTag('home', 'JOB');
  expect(await local.getRecentTags()).toEqual(['Office', 'Job']);
  await local.renameRecentTag(' office ', null);
  expect(await local.getRecentTags()).toEqual(['Job']);
  expect(await local.getRecentLabels()).toEqual(['Docs', 'Bug']);
});

it('reads a group stored without a list ids array as having no lists', async () => {
  const kv = new MemoryKeyValueStore();
  const local = new LocalMeta(kv);
  await kv.set('groups', JSON.stringify({ version: 1, value: [{ id: 'g', name: 'G' }, { id: 'h', name: 'H', listIds: ['a'] }] }));
  expect(await local.getGroups()).toEqual([{ id: 'g', name: 'G', listIds: [] }, { id: 'h', name: 'H', listIds: ['a'] }]);
  await local.removeList('a');
  expect(await local.getGroups()).toEqual([{ id: 'g', name: 'G', listIds: [] }, { id: 'h', name: 'H', listIds: [] }]);
});

describe('synchronous reads (what the screens gate on)', () => {
  it('know nothing before load, then what is stored for the given lists and boards', async () => {
    const kv = new MemoryKeyValueStore();
    const writer = new LocalMeta(kv);
    await writer.setGroups([{ id: 'g', name: 'G', listIds: ['a'] }]);
    await writer.setListPrefs('a', { sort: 'title', showCompleted: false });
    await writer.setBoardPrefs('b', { view: 'columns', currentColumnId: 'c' });
    await keepIcon(kv, 'a', 'star');
    const local = new LocalMeta(kv);
    expect(local.groups()).toBeUndefined();
    expect(local.smartLists()).toBeUndefined();
    expect(local.listPrefs('a')).toBeUndefined();
    expect(local.boardPrefs('b')).toBeUndefined();
    expect(local.icon('a')).toBeUndefined();
    await local.load({ lists: ['a'], boards: ['b'] });
    expect(local.groups()).toEqual([{ id: 'g', name: 'G', listIds: ['a'] }]);
    expect(local.smartLists()).toEqual([]);
    expect(local.listPrefs('a')).toEqual({ sort: 'title', showCompleted: false });
    expect(local.boardPrefs('b')).toEqual({ view: 'columns', currentColumnId: 'c' });
    expect(local.icon('a')).toBe('star');
    expect(local.listPrefs('new')).toBeNull();
  });

  it('follow every write of this LocalMeta', async () => {
    const kv = new MemoryKeyValueStore();
    await keepIcon(kv, 'a', 'star');
    const local = new LocalMeta(kv);
    await local.load({ lists: ['a'], boards: [] });
    await local.setGroups([{ id: 'g', name: 'G', listIds: ['c', 'b'] }]);
    await local.updateGroups(groups => [...groups, { id: 'h', name: 'H', listIds: [] }]);
    expect(local.groups()?.map(g => g.id)).toEqual(['g', 'h']);
    const smart: SmartListDefinition[] = [{ id: 's', name: 'S', icon: 'star', color: '#000000', filter: { includeCompleted: true } }];
    await local.setSmartLists(smart);
    expect(local.smartLists()).toEqual(smart);
    await local.setListPrefs('c', { sort: 'due', showCompleted: true });
    expect(local.listPrefs('c')).toEqual({ sort: 'due', showCompleted: true });
    expect(local.icon('a')).toBe('star');
    await local.removeList('a');
    expect(local.icon('a')).toBeNull();
    await local.removeList('c');
    expect(local.listPrefs('c')).toBeNull();
    expect(local.groups()?.[0].listIds).toEqual(['b']);
    await local.setBoardPrefs('y', { view: 'columns' });
    expect(local.boardPrefs('y')).toEqual({ view: 'columns' });
    await local.forgetBoard('y');
    expect(local.boardPrefs('y')).toBeNull();
  });

  it('a write that fails leaves the read as it was; an async read fills what was unknown', async () => {
    const kv = new MemoryKeyValueStore();
    const local = new LocalMeta(kv);
    await local.setListPrefs('a', { sort: 'due', showCompleted: true });
    jest.spyOn(kv, 'set').mockRejectedValueOnce(new Error('disk'));
    await expect(local.setListPrefs('a', { sort: 'title', showCompleted: false })).rejects.toThrow('disk');
    expect(local.listPrefs('a')).toEqual({ sort: 'due', showCompleted: true });
    expect(local.boardPrefs('b')).toBeUndefined();
    await kv.set('board:b', JSON.stringify({ version: 1, value: { view: 'list' } }));
    expect(await local.getBoardPrefs('b')).toEqual({ view: 'list' });
    expect(local.boardPrefs('b')).toEqual({ view: 'list' });
  });
});

it('only the keys the synchronous reads answer are kept in memory (the CACHED pattern is anchored)', () => {
  for (const key of ['groups', 'smartLists', 'list:a', 'board:b', 'icon:c']) expect(cachedKey(key)).toBe(true);
  for (const key of ['groupsBackup', 'smartListsOld', 'recentTags', 'recentLabels', 'xlist:a', 'my-board:b']) expect(cachedKey(key)).toBe(false);
});

it('LocalMeta keys are unchanged by the rename', async () => {
  const kv = new MemoryKeyValueStore();
  const calls = [jest.spyOn(kv, 'get'), jest.spyOn(kv, 'set'), jest.spyOn(kv, 'remove')];
  const local = new LocalMeta(kv);
  await local.setListPrefs('a', { sort: 'due', showCompleted: true });
  await local.setBoardPrefs('b', { view: 'list' });
  await local.getIcon('a'); // nothing writes an icon now: its key is the one read
  await local.setGroups([{ id: 'g', name: 'G', listIds: ['a'] }]);
  expect(calls[1].mock.calls.map(([key]) => key)).toEqual(['list:a', 'board:b', 'groups']);
  expect(calls[0].mock.calls.map(([key]) => key)).toEqual(['icon:a']);
  await local.removeList('a');
  expect(calls[2].mock.calls.map(([key]) => key)).toEqual(['list:a', 'icon:a']);
});
