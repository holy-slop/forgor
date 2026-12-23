import type { TaskListInfo } from '../../../data/caldav';
import { MemoryListCollections } from '../../../data/demo';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { resolveIcons, saveList, ListRemoval, HomeQueue } from '../operations';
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

function setup() {
  return { lists: new MemoryListCollections(calendars), meta: new LocalMeta(new MemoryKeyValueStore()) };
}
test('DAV icon wins, then local choice, then default', async () => {
  const { meta } = setup();
  await meta.setIcon('A', 'star');
  await meta.setIcon('B', 'heart');
  const resolved = await resolveIcons(meta, [{ ...calendars[0], icon: 'sun.max' }, ...calendars.slice(1)]);
  expect(resolved.map(l => l.icon)).toEqual(['sun.max', 'heart', 'list.bullet']);
});
test('unsupported icon cannot break creation or rename and both choices persist', async () => {
  const services = setup();
  const { lists, meta } = services;
  const create = jest.spyOn(lists, 'createList');
  const update = lists.updateList.bind(lists);
  jest.spyOn(lists, 'updateList').mockImplementation((url, patch) =>
    'icon' in patch ? Promise.reject(new Error('unsupported')) : update(url, patch));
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
  const services = setup();
  await saveList(services, { name: 'A', color: '#123456', icon: 'star' }, 'A');
  expect((await services.lists.listTaskLists())[0].icon).toBe('star');
  expect(await services.meta.getIcon('A')).toBe('star');
});

test.each(['forgetList', 'setGroups'] as const)('retry after %s failure skips DELETE', async key => {
  const services = setup();
  const removal = new ListRemoval();
  const del = jest.spyOn(services.lists, 'deleteList');
  jest.spyOn(services.meta, key).mockRejectedValueOnce(new Error('local'));
  await expect(removal.remove(services, 'A', rows())).rejects.toThrow('local');
  await removal.remove(services, 'A', rows(groups, calendars.slice(1)));
  expect(del).toHaveBeenCalledTimes(1);
  expect(roots(await services.meta.getGroups(), calendars.slice(1))).toEqual(['First', 'B', 'Second', 'C']);
});
test('lost DELETE response with confirmed absence still cleans up', async () => {
  const services = setup();
  const del = services.lists.deleteList.bind(services.lists);
  jest.spyOn(services.lists, 'deleteList').mockImplementation(async url => {
    await del(url);
    throw new Error('lost');
  });
  await services.meta.setIcon('A', 'star');
  await new ListRemoval().remove(services, 'A', rows());
  expect(await services.meta.getIcon('A')).toBeNull();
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

test('failed DELETE with list still present leaves local data intact', async () => {
  const services = setup();
  await services.meta.setIcon('A', 'star');
  jest.spyOn(services.lists, 'deleteList').mockRejectedValueOnce(new Error('denied'));
  const removal = new ListRemoval();
  await expect(removal.remove(services, 'A', rows())).rejects.toThrow('denied');
  await removal.cleanup(services.meta);
  expect(await services.meta.getIcon('A')).toBe('star');
});

test('already absent list needs only metadata cleanup', async () => {
  const services = setup();
  const del = jest.spyOn(services.lists, 'deleteList');
  await services.meta.setIcon('A', 'star');
  await new ListRemoval().remove(services, 'A', rows(groups, calendars.slice(1)));
  expect(del).not.toHaveBeenCalled();
  expect(await services.meta.getIcon('A')).toBeNull();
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

test('retrying Save after local icon failure only finishes the created list icon', async () => {
  const services = { ...setup(), registerList: jest.fn() };
  const create = jest.spyOn(services.lists, 'createList');
  const patch = jest.spyOn(services.lists, 'updateList');
  jest.spyOn(services.meta, 'setIcon').mockRejectedValueOnce(new Error('local'));
  const progress = {};
  const save = () => saveList(services, { name: 'New', color: '#123456', icon: 'star' }, undefined, progress);
  await expect(save()).rejects.toThrow('local');
  const url = await save();
  expect(create).toHaveBeenCalledTimes(1);
  expect(services.registerList.mock.calls).toEqual([[url]]);
  expect(await services.meta.getIcon(url)).toBe('star');
  expect(patch.mock.calls).toEqual([[url, { icon: 'star' }]]);
});

test('releasing a member and deleting its group restore nonalphabetical calendar order', async () => {
  const { lists, meta } = setup();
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
  const { lists, meta } = setup();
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
  function spied() {
    const services = setup();
    const update = jest.spyOn(services.lists, 'updateList');
    const setIcon = jest.spyOn(services.meta, 'setIcon');
    return { services, update, setIcon };
  }
  test('untouched: no write at all', async () => {
    const { services, update, setIcon } = spied();
    await saveList(services, { ...initial, initial }, 'A');
    expect(update).not.toHaveBeenCalled();
    expect(setIcon).not.toHaveBeenCalled();
  });
  test('only the name: displayName only', async () => {
    const { services, update, setIcon } = spied();
    await saveList(services, { ...initial, name: 'Renamed', initial }, 'A');
    expect(update.mock.calls).toEqual([['A', { displayName: 'Renamed' }]]);
    expect(setIcon).not.toHaveBeenCalled();
  });
  test('only the icon: the icon only', async () => {
    const { services, update, setIcon } = spied();
    await saveList(services, { ...initial, icon: 'star', initial }, 'A');
    expect(update.mock.calls).toEqual([['A', { icon: 'star' }]]);
    expect(setIcon.mock.calls).toEqual([['A', 'star']]);
  });
  test('only the colour: the colour only', async () => {
    const { services, update } = spied();
    await saveList(services, { ...initial, color: '#FF3B30', initial }, 'A');
    expect(update.mock.calls).toEqual([['A', { color: '#FF3B30' }]]);
  });
  test.each(['#0082c9', '#0082C9FF', '0082c9ff'])('a case or alpha-only colour difference (%s) is no change', async color => {
    const { services, update, setIcon } = spied();
    await saveList(services, { ...initial, color, initial }, 'A');
    expect(update).not.toHaveBeenCalled();
    expect(setIcon).not.toHaveBeenCalled();
  });
});
