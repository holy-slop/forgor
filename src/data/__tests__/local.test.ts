import { LocalMeta, MemoryKeyValueStore, type SmartListDefinition } from '../local';

const store = new MemoryKeyValueStore();
const meta = new LocalMeta(store);

it('persists groups and filters as independent snapshots', async () => {
  const groups = [{ id: 'g', name: 'Group', listUrls: ['b', 'a'] }];
  const smart: SmartListDefinition[] = [{
    id: 's', name: 'Smart', icon: 'star', color: '#000000',
    filter: { tags: { mode: 'all', values: ['a'] }, date: { kind: 'today' },
      listUrls: ['a'], includeCompleted: false },
  }];
  await meta.setGroups(groups);
  await meta.setSmartLists(smart);
  const reopened = new LocalMeta(store);
  expect(await reopened.getSmartLists()).toEqual(smart);
  expect(await reopened.getGroups()).toEqual(groups);
  groups[0].listUrls.reverse();
  expect(await meta.getGroups()).not.toEqual(groups);
});

it('isolates sections, membership, prefs and icons by list and board', async () => {
  const sections = [{ id: 's', name: 'Section', order: 2 }];
  await meta.setSections('a', sections);
  await meta.setMembership('a', { uid: 's' });
  await meta.setListPrefs('a', { sort: 'due', showCompleted: true });
  await meta.setBoardPrefs(1, { view: 'columns', currentStackId: 2 });
  await meta.setIcon('a', 'star');
  expect(await meta.getSections('a')).toEqual(sections);
  expect(await meta.getMembership('a')).toEqual({ uid: 's' });
  expect(await meta.getListPrefs('a')).toEqual({ sort: 'due', showCompleted: true });
  expect(await meta.getBoardPrefs(1)).toEqual({ view: 'columns', currentStackId: 2 });
  expect(await meta.getIcon('a')).toBe('star');
  expect(await meta.getSections('b')).toEqual([]);
  expect(await meta.getMembership('b')).toEqual({});
  expect(await meta.getListPrefs('b')).toBeNull();
  expect(await meta.getBoardPrefs(2)).toBeNull();
  expect(await meta.getIcon('b')).toBeNull();
  await meta.setIcon('a', null);
  expect(await store.get('icon:a')).toBeNull();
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
  await local.setSections('a', [{ id: 's', name: 'Section', order: 0 }]);
  await local.setMembership('a', { uid: 's' });
  await local.setListPrefs('a', { sort: 'due', showCompleted: true });
  await local.setIcon('a', 'star');
  await local.setIcon('b', 'heart');
  await local.setBoardPrefs(1, { view: 'columns' });
  await local.setBoardPrefs(2, { view: 'list' });
  await local.forgetList('a');
  await local.forgetBoard(1);
  for (const key of ['sections:a', 'membership:a', 'list:a', 'icon:a', 'board:1']) {
    expect(await kv.get(key)).toBeNull();
  }
  expect(await local.getIcon('b')).toBe('heart');
  expect(await local.getBoardPrefs(2)).toEqual({ view: 'list' });
});
