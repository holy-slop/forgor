import type { TaskListInfo } from '../../../data/caldav';
import { CollectionController } from '../../../data/collections';
import { MemoryListCollections } from '../../../data/demo';
import { HttpError } from '../../../data/errors';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { ConflictCenter } from '../../../data/sync/conflicts';
import { MemorySyncStore } from '../../../data/sync/store';
import { resolveIcons, saveList, ListRemoval, HomeQueue, writeGroups } from '../operations';
import { buildHome, placeGroups, replaceGroup, type Group } from '../home';

const calendars = ['A', 'B', 'C'].map((url, order) => ({ url, displayName: url, order, readOnly: false }));
const first = { id: 'First', name: 'First', listUrls: [], position: 1 };
const second = { ...first, id: 'Second', position: 3 };
const groups = [first, second];
function rows(items = groups as Group[], lists: TaskListInfo[] = calendars) {
  return buildHome({ lists, tasks: [], dueItems: [] }, items, [], new Date()).rows;
}
function roots(items: Group[], lists: TaskListInfo[] = calendars) {
  return rows(items, lists).flatMap(r => r.kind === 'group' ? [r.group.id] : r.parent ? [] : [r.list.url]);
}

test('surviving group stays between B and C through removal and membership edits', () => {
  expect(roots(groups)).toEqual(['A', 'First', 'B', 'Second', 'C']);
  expect(roots(placeGroups(rows(), [second]))).toEqual(['A', 'B', 'Second', 'C']);
  const joined = placeGroups(rows(), [{ ...first, listUrls: ['A'] }, second]);
  expect(roots(joined)).toEqual(['First', 'B', 'Second', 'C']);
  expect(roots(placeGroups(rows(joined), groups))).toEqual(['A', 'First', 'B', 'Second', 'C']);
});

/** The demo calendar home, its lists as the CollectionController knows them after discovery. */
async function setup(seed: TaskListInfo[] = calendars) {
  const lists = new MemoryListCollections(seed);
  const collections = new CollectionController({
    api: lists, records: new MemorySyncStore(), conflicts: new ConflictCenter(new MemorySyncStore()),
  });
  collections.applyDiscovery(await lists.listTaskLists());
  return { lists, collections, meta: new LocalMeta(new MemoryKeyValueStore()) };
}
/** Lists in the demo calendar home, so a list created here gets the URL the server gives it. */
const demoCalendars = calendars.map(l => ({ ...l, url: `memory://demo/${l.url}/` }));
const refused = () => new HttpError('Forbidden', 403);
test('DAV icon wins, then local choice, then default', async () => {
  const { meta } = await setup();
  await meta.setIcon('A', 'star');
  await meta.setIcon('B', 'heart');
  const resolved = await resolveIcons(meta, [{ ...calendars[0], icon: 'sun.max' }, ...calendars.slice(1)]);
  expect(resolved.map(l => l.icon)).toEqual(['sun.max', 'heart', 'list.bullet']);
});
test('unsupported icon cannot break creation or rename and both choices persist', async () => {
  const services = await setup(demoCalendars);
  const { lists, meta } = services;
  const create = jest.spyOn(lists, 'createList');
  const update = lists.updateList.bind(lists);
  jest.spyOn(lists, 'updateList').mockImplementation((url, patch) =>
    'icon' in patch ? Promise.reject(refused()) : update(url, patch));
  const input = { name: 'New', color: '#123456', icon: 'star' };
  const url = await saveList(services, input);
  expect(create).toHaveBeenCalledTimes(1);
  expect(create.mock.calls[0][0]).not.toHaveProperty('icon');
  expect(await meta.getIcon(url)).toBe('star');
  await saveList(services, { ...input, name: 'Changed', icon: 'heart' }, url);
  expect(await resolveIcons(meta, await lists.listTaskLists())).toContainEqual(
    expect.objectContaining({ url, displayName: 'Changed', icon: 'heart' }));
});
test('local copy survives a successful icon patch followed by property loss', async () => {
  const services = await setup();
  await saveList(services, { name: 'A', color: '#123456', icon: 'star' }, 'A');
  expect((await services.lists.listTaskLists())[0].icon).toBe('star');
  expect(await services.meta.getIcon('A')).toBe('star');
});

test('retry after a groups write failure skips DELETE', async () => {
  const services = await setup();
  const removal = new ListRemoval();
  const del = jest.spyOn(services.lists, 'deleteList');
  await services.meta.setGroups(groups);
  jest.spyOn(services.meta, 'updateGroups').mockRejectedValueOnce(new Error('local'));
  await expect(removal.remove(services, 'A', rows())).rejects.toThrow('local');
  await removal.remove(services, 'A', rows(groups, calendars.slice(1)));
  expect(del).toHaveBeenCalledTimes(1);
  expect(roots(await services.meta.getGroups(), calendars.slice(1))).toEqual(['First', 'B', 'Second', 'C']);
});
test('lost DELETE response: the delete stays queued and Home\'s layout goes ahead without it', async () => {
  const services = await setup();
  const del = services.lists.deleteList.bind(services.lists);
  jest.spyOn(services.lists, 'deleteList').mockImplementation(async url => {
    await del(url);
    throw new Error('lost');
  });
  await services.meta.setIcon('A', 'star');
  await services.meta.setGroups(groups);
  await new ListRemoval().remove(services, 'A', rows());
  // Its local data goes only once the list is forgotten (the account store), not here.
  expect(await services.meta.getIcon('A')).toBe('star');
  expect(roots(await services.meta.getGroups(), calendars.slice(1))).toEqual(['First', 'B', 'Second', 'C']);
  expect(services.collections.getSnapshot().lists.map(l => l.url)).toEqual(['B', 'C']);
});

test('offline: the list is deleted here at once and the DELETE waits', async () => {
  const services = await setup();
  const del = jest.spyOn(services.lists, 'deleteList');
  jest.spyOn(services.lists, 'listTaskLists').mockRejectedValue(new TypeError('Network request failed'));
  await services.meta.setIcon('A', 'star');
  await new ListRemoval().remove(services, 'A', rows());
  expect(del).not.toHaveBeenCalled();
  expect(await services.meta.getIcon('A')).toBe('star'); // a held delete (#29) may still keep it
  expect(services.collections.getSnapshot()).toMatchObject({ pending: 1 });
  expect(services.collections.getSnapshot().lists.map(l => l.url)).toEqual(['B', 'C']);
});
test('pull and retry await one full operation after incremental work', async () => {
  const queue = new HomeQueue();
  let release!: () => void;
  const work = jest.fn(() => new Promise<boolean>(resolve => { release = () => resolve(true); }));
  const incremental = queue.run(work, false);
  const pull = queue.run(work, true);
  expect(queue.run(work, true)).toBe(pull);
  expect(work).toHaveBeenCalledTimes(1);
  release();
  await incremental;
  await Promise.resolve();
  expect(work).toHaveBeenCalledTimes(2);
  const during = queue.run(work, true);
  let done = false;
  void pull.then(() => { done = true; });
  await Promise.resolve();
  expect(done).toBe(false);
  release();
  await Promise.all([during, pull]);
  expect(work).toHaveBeenCalledTimes(2);
});

test('a refused DELETE brings the list back and leaves local data intact', async () => {
  const services = await setup();
  await services.meta.setIcon('A', 'star');
  jest.spyOn(services.lists, 'deleteList').mockRejectedValueOnce(refused());
  const removal = new ListRemoval();
  await expect(removal.remove(services, 'A', rows())).rejects.toMatchObject({ status: 403 });
  await removal.cleanup(services.meta);
  expect(await services.meta.getIcon('A')).toBe('star');
  expect(services.collections.getSnapshot().lists.map(l => l.url)).toEqual(['A', 'B', 'C']);
});

test('already absent list needs only the layout (the account store forgot it)', async () => {
  const services = await setup();
  const del = jest.spyOn(services.lists, 'deleteList');
  await services.meta.setGroups(groups);
  await new ListRemoval().remove(services, 'A', rows(groups, calendars.slice(1)));
  expect(del).not.toHaveBeenCalled();
  expect((await services.meta.getGroups()).map(g => g.id)).toEqual(['First', 'Second']);
});

test('the layout keeps group membership the account store changed meanwhile', async () => {
  const services = await setup();
  const removal = new ListRemoval();
  const member = [{ ...first, listUrls: ['B'] }, second];
  await services.meta.setGroups(member);
  jest.spyOn(services.meta, 'updateGroups').mockRejectedValueOnce(new Error('local'));
  await expect(removal.remove(services, 'A', rows(member))).rejects.toThrow('local');
  await services.meta.setGroups([{ ...first, listUrls: [] }, second]); // B was forgotten meanwhile
  await removal.cleanup(services.meta);
  expect((await services.meta.getGroups()).map(g => g.listUrls)).toEqual([[], []]);
});

test('retrying a refused rename sends it again', async () => {
  const services = await setup();
  jest.spyOn(services.lists, 'updateList').mockRejectedValueOnce(refused());
  const progress = {};
  const draft = { name: 'Renamed', color: '#0082C9', icon: 'list.bullet', initial: { name: 'A', color: '#0082C9', icon: 'list.bullet' } };
  await expect(saveList(services, draft, 'A', progress)).rejects.toMatchObject({ status: 403 });
  expect(services.collections.getSnapshot().lists[0].displayName).toBe('A');
  await saveList(services, draft, 'A', progress);
  expect((await services.lists.listTaskLists()).find(l => l.url === 'A')?.displayName).toBe('Renamed');
});

test('retrying a list whose create was refused sends the create again', async () => {
  const services = await setup(demoCalendars);
  const create = jest.spyOn(services.lists, 'createList').mockRejectedValueOnce(refused());
  const progress = {};
  const draft = { name: 'New', color: '#123456', icon: '' };
  await expect(saveList(services, draft, undefined, progress)).rejects.toMatchObject({ status: 403 });
  const url = await saveList(services, draft, undefined, progress);
  expect(create).toHaveBeenCalledTimes(2);
  expect((await services.lists.listTaskLists()).map(l => l.url)).toContain(url);
});

test('releasing A preserves Second before B when A and B tie in account order', () => {
  const tied = ['B', 'A', 'C'].map(url => ({
    url, displayName: url === 'C' ? 'Z' : 'Same', readOnly: false,
  }));
  const keep = { ...second, position: 0 };
  const initial = [keep, { ...first, listUrls: ['A'] }];
  expect(roots(initial, tied)).toEqual(['Second', 'First', 'B', 'C']);
  expect(roots(placeGroups(rows(initial, tied), [keep]), tied)).toEqual(['Second', 'B', 'A', 'C']);
});

test('retrying Save after local icon failure creates the list once, with its icon', async () => {
  const services = await setup(demoCalendars);
  const create = jest.spyOn(services.lists, 'createList');
  const patch = jest.spyOn(services.lists, 'updateList');
  jest.spyOn(services.meta, 'setIcon').mockRejectedValueOnce(new Error('local'));
  const progress = {};
  const save = () => saveList(services, { name: 'New', color: '#123456', icon: 'star' }, undefined, progress);
  await expect(save()).rejects.toThrow('local');
  const url = await save();
  expect(create).toHaveBeenCalledTimes(1);
  expect(await services.meta.getIcon(url)).toBe('star');
  expect(patch.mock.calls).toEqual([[url, { icon: 'star' }]]);
  expect((await services.lists.listTaskLists()).find(l => l.url === url)).toMatchObject({ displayName: 'New', icon: 'star' });
});

test('a list created offline is shown at once and created when the server can be reached', async () => {
  const services = await setup(demoCalendars);
  const create = jest.spyOn(services.lists, 'createList').mockRejectedValueOnce(new TypeError('Network request failed'));
  const url = await saveList(services, { name: 'Trip', color: '#123456', icon: 'airplane' });
  expect(services.collections.getSnapshot().lists.find(l => l.url === url)).toMatchObject({ displayName: 'Trip' });
  expect(services.collections.exists(url)).toBe(false);
  create.mockRestore();
  await services.collections.flush();
  expect(services.collections.exists(url)).toBe(true);
  expect((await services.lists.listTaskLists()).map(l => l.url)).toContain(url);
});

test('releasing a member and deleting its group restore nonalphabetical calendar order', async () => {
  const { lists, meta } = await setup();
  await lists.updateList('C', { order: -1 });
  const grouped = { ...first, listUrls: ['B', 'A'] };
  await meta.setGroups([grouped]);
  const read = async () => rows(await meta.getGroups(), await lists.listTaskLists());
  const edited = { ...grouped, listUrls: ['B'] };
  await meta.setGroups(placeGroups(await read(), replaceGroup(await meta.getGroups(), edited)));
  expect((await read()).map(r => r.key)).toEqual(['list:C', 'list:A', 'group:First', 'list:B']);
  await meta.setGroups(placeGroups(await read(), replaceGroup(await meta.getGroups(), edited, true)));
  expect((await read()).map(r => r.key)).toEqual(['list:C', 'list:A', 'list:B']);
});

test('deleting a group releases both members in stored C-before-A order', async () => {
  const { lists, meta } = await setup();
  await lists.updateList('C', { order: -1 });
  const group = { ...first, listUrls: ['C', 'A'] };
  await meta.setGroups([group]);
  const before = rows(await meta.getGroups(), await lists.listTaskLists());
  expect(before.filter(r => r.kind === 'list' && r.parent === group.id).map(r => r.key))
    .toEqual(['list:C', 'list:A']);
  await meta.setGroups(placeGroups(before, replaceGroup(await meta.getGroups(), group, true)));
  expect(roots(await meta.getGroups(), await lists.listTaskLists())).toEqual(['C', 'A', 'B']);
});

function deferred() {
  let resolve!: (value: boolean) => void;
  const promise = new Promise<boolean>(r => { resolve = r; });
  return { promise, resolve };
}

test('queues a second write behind a running one', async () => {
  const queue = new HomeQueue();
  const a = deferred();
  const order: string[] = [];
  const first = queue.run(() => { order.push('a'); return a.promise; }, false);
  const second = queue.run(async () => { order.push('b'); return true; }, false);
  await Promise.resolve();
  expect(order).toEqual(['a']);
  a.resolve(true);
  expect(await Promise.all([first, second])).toEqual([true, true]);
  expect(order).toEqual(['a', 'b']);
});

test('queues a write behind a full refresh', async () => {
  const queue = new HomeQueue();
  const refresh = deferred();
  const order: string[] = [];
  const full = queue.run(() => { order.push('full'); return refresh.promise; }, true);
  const write = queue.run(async () => { order.push('write'); return true; }, false);
  await Promise.resolve();
  expect(order).toEqual(['full']);
  refresh.resolve(true);
  expect(await Promise.all([full, write])).toEqual([true, true]);
  expect(order).toEqual(['full', 'write']);
});

test('coalesces concurrent full refreshes', async () => {
  const queue = new HomeQueue();
  const refresh = deferred();
  const work = jest.fn(() => refresh.promise);
  const first = queue.run(work, true);
  expect(queue.run(work, true)).toBe(first);
  refresh.resolve(true);
  await first;
  expect(work).toHaveBeenCalledTimes(1);
});

// Byte-for-byte rule: Done on settings writes only what the user changed against what the sheet
// opened with. The server reads '#0082c9ff' as '#0082C9' and would get '#0082C9FF' back.
describe('saving list settings writes only changed fields', () => {
  const initial = { name: 'A', color: '#0082C9', icon: 'list.bullet' };
  async function spied() {
    const services = await setup();
    const update = jest.spyOn(services.lists, 'updateList');
    const setIcon = jest.spyOn(services.meta, 'setIcon');
    return { services, update, setIcon };
  }
  test('untouched: no write at all', async () => {
    const { services, update, setIcon } = await spied();
    await saveList(services, { ...initial, initial }, 'A');
    expect(update).not.toHaveBeenCalled();
    expect(setIcon).not.toHaveBeenCalled();
  });
  test('only the name: displayName only', async () => {
    const { services, update, setIcon } = await spied();
    await saveList(services, { ...initial, name: 'Renamed', initial }, 'A');
    expect(update.mock.calls).toEqual([['A', { displayName: 'Renamed' }]]);
    expect(setIcon).not.toHaveBeenCalled();
  });
  test('only the icon: the icon only', async () => {
    const { services, update, setIcon } = await spied();
    await saveList(services, { ...initial, icon: 'star', initial }, 'A');
    expect(update.mock.calls).toEqual([['A', { icon: 'star' }]]);
    expect(setIcon.mock.calls).toEqual([['A', 'star']]);
  });
  test('only the colour: the colour only', async () => {
    const { services, update } = await spied();
    await saveList(services, { ...initial, color: '#FF3B30', initial }, 'A');
    expect(update.mock.calls).toEqual([['A', { color: '#FF3B30' }]]);
  });
  test.each(['#0082c9', '#0082C9FF', '0082c9ff'])('a case or alpha-only colour difference (%s) is no change', async color => {
    const { services, update, setIcon } = await spied();
    await saveList(services, { ...initial, color, initial }, 'A');
    expect(update).not.toHaveBeenCalled();
    expect(setIcon).not.toHaveBeenCalled();
  });
});

test('writeGroups names a moved list at its new URL and leaves out a forgotten one, as of the write', async () => {
  const meta = new LocalMeta(new MemoryKeyValueStore());
  const collections = { current: (url: string) => url === 'old' ? 'new' : url, forgotten: (url: string) => url === 'gone' };
  await writeGroups(meta, collections, [{ id: 'g', name: 'G', listUrls: ['old', 'gone', 'b', 'new'], position: 1 } as Group]);
  expect(await meta.getGroups()).toEqual([{ id: 'g', name: 'G', listUrls: ['new', 'b'], position: 1 }]);
});
