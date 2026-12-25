import type { TaskListInfo } from '../../../data/caldav';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { makeWorkspace } from '../../../data/store/__tests__/fixtures';
import { workspaceAccount } from '../../__tests__/helpers/workspaceSource';
import { resolveIcons, saveList } from '../operations';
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
/** C first (order -1), then A and B. */
const reordered = [{ ...calendars[2], order: -1 }, calendars[0], calendars[1]];

test('surviving group stays between B and C through removal and membership edits', () => {
  expect(roots(groups)).toEqual(['A', 'First', 'B', 'Second', 'C']);
  expect(roots(placeGroups(rows(), [second]))).toEqual(['A', 'B', 'Second', 'C']);
  const joined = placeGroups(rows(), [{ ...first, listUrls: ['A'] }, second]);
  expect(roots(joined)).toEqual(['First', 'B', 'Second', 'C']);
  expect(roots(placeGroups(rows(joined), groups))).toEqual(['A', 'First', 'B', 'Second', 'C']);
});

test('the list\'s own icon wins, then the one kept on the device, then the default', async () => {
  const meta = new LocalMeta(new MemoryKeyValueStore());
  await meta.setIcon('A', 'star');
  await meta.setIcon('B', 'heart');
  const resolved = await resolveIcons(meta, [{ ...calendars[0], icon: 'sun.max' }, ...calendars.slice(1)]);
  expect(resolved.map(l => l.icon)).toEqual(['sun.max', 'heart', 'list.bullet']);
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

test('releasing a member and deleting its group restore nonalphabetical calendar order', () => {
  const grouped = { ...first, listUrls: ['B', 'A'] };
  const edited = { ...grouped, listUrls: ['B'] };
  const once = placeGroups(rows([grouped], reordered), replaceGroup([grouped], edited));
  expect(rows(once, reordered).map(r => r.key)).toEqual(['list:C', 'list:A', 'group:First', 'list:B']);
  const gone = placeGroups(rows(once, reordered), replaceGroup(once, edited, true));
  expect(rows(gone, reordered).map(r => r.key)).toEqual(['list:C', 'list:A', 'list:B']);
});

test('deleting a group releases both members in stored C-before-A order', () => {
  const group = { ...first, listUrls: ['C', 'A'] };
  const before = rows([group], reordered);
  expect(before.filter(r => r.kind === 'list' && r.parent === group.id).map(r => r.key))
    .toEqual(['list:C', 'list:A']);
  expect(roots(placeGroups(before, replaceGroup([group], group, true)), reordered)).toEqual(['C', 'A', 'B']);
});

test('a new list is created with its name, colour and icon', async () => {
  const { workspace } = await makeWorkspace();
  const id = saveList(workspaceAccount(workspace), { name: 'Trip', color: '#123456', icon: 'airplane' });
  expect(workspace.store.getState().tables.lists.get(id)?.data).toMatchObject({ name: 'Trip', color: '#123456', icon: 'airplane' });
});

// Byte-for-byte rule: Done on settings writes only what the user changed against what the sheet
// opened with. '#0082c9ff' is '#0082C9'.
describe('saving list settings writes only changed fields', () => {
  const initial = { name: 'A', color: '#0082C9', icon: 'list.bullet' };
  async function spied() {
    const { workspace, ids } = await makeWorkspace({ lists: [{ name: 'A' }] });
    const account = workspaceAccount(workspace);
    const update = jest.spyOn(account, 'updateList');
    return { account, update, id: ids.A };
  }
  test('untouched: no write at all', async () => {
    const { account, update, id } = await spied();
    saveList(account, { ...initial, initial }, id);
    expect(update).not.toHaveBeenCalled();
  });
  test('only the name: displayName only', async () => {
    const { account, update, id } = await spied();
    saveList(account, { ...initial, name: 'Renamed', initial }, id);
    expect(update.mock.calls).toEqual([[id, { displayName: 'Renamed' }]]);
    expect(account.lists()[0].displayName).toBe('Renamed');
  });
  test('only the icon: the icon only', async () => {
    const { account, update, id } = await spied();
    saveList(account, { ...initial, icon: 'star', initial }, id);
    expect(update.mock.calls).toEqual([[id, { icon: 'star' }]]);
  });
  test('only the colour: the colour only', async () => {
    const { account, update, id } = await spied();
    saveList(account, { ...initial, color: '#FF3B30', initial }, id);
    expect(update.mock.calls).toEqual([[id, { color: '#FF3B30' }]]);
  });
  test.each(['#0082c9', '#0082C9FF', '0082c9ff'])('a case or alpha-only colour difference (%s) is no change', async color => {
    const { account, update, id } = await spied();
    saveList(account, { ...initial, color, initial }, id);
    expect(update).not.toHaveBeenCalled();
  });
});
