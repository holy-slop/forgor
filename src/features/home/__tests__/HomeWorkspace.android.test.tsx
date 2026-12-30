import { act } from 'react';
import { createRoot } from 'test-renderer';

import { androidTree } from '../../../__tests__/helpers/androidTree';
import { makeWorkspace, type WorkspaceSeed } from '../../../data/store/__tests__/fixtures';
import { withWorkspace } from '../../__tests__/helpers/withWorkspace';
import { accountSourceOf, boardsSourceOf } from '../../sources';
import { HomeScreen } from '../HomeScreen';

/** Home in Compose over a real workspace: what `HomeScreen.android.test.tsx` can't see with its mocked data. */

jest.mock('expo', () => jest.requireActual('../../../__tests__/helpers/androidTree').mockExpo());
jest.mock('../../../../modules/forgor-compose');

let root: ReturnType<typeof createRoot>;
let screen: ReturnType<typeof androidTree>;

async function show(seed: WorkspaceSeed) {
  const { workspace } = await makeWorkspace(seed);
  root = createRoot();
  screen = androidTree(root);
  const services = { account: accountSourceOf(workspace), boards: boardsSourceOf(workspace), meta: workspace.meta };
  await act(async () => root.render(withWorkspace(workspace, <HomeScreen services={services} navigate={() => {}} active />)));
  await act(async () => {});
}
afterEach(() => act(async () => root.unmount()));

const list = () => screen.all('ReorderableList')[0].props;
/** My Lists from top to bottom; a list in a group is indented. */
const names = () => list().data.flatMap((item: any) => item.kind !== 'list' ? []
  : item.row.kind === 'group' ? [item.row.group.name] : [(item.row.parent ? '  ' : '') + item.row.list.name]);

test('a list is dragged past a group with its lists, and back', async () => {
  await show({ lists: [{ name: 'Work' }, { name: 'Garden' }, { name: 'Play' }] });
  await screen.press('home-menu');
  await screen.press('new-group');
  await screen.type('settings-name', 'Home');
  await screen.press('include-1');
  await screen.press('settings-save');
  await screen.press('home-menu');
  await screen.press('home-edit-start');
  /** Puts it before the row at `to`, both counted within My Lists. */
  const drag = (name: string, to: number) => act(async () => {
    const first = list().data.findIndex((item: any) => item.kind === 'list');
    list().onMove(first + names().indexOf(name), first + to);
  });
  expect(names()).toEqual(['Work', 'Play', 'Home', '  Garden']);
  await drag('Work', 4);
  expect(names()).toEqual(['Play', 'Home', '  Garden', 'Work']);
  await drag('Work', 1);
  expect(names()).toEqual(['Play', 'Work', 'Home', '  Garden']);
  await drag('Home', 0);
  expect(names()).toEqual(['Home', '  Garden', 'Play', 'Work']);
});

test('without lists and boards it says how to make them, until there are some', async () => {
  await show({});
  expect(screen.texts()).toEqual(expect.arrayContaining(['No lists', 'No boards']));
  expect(screen.texts()).not.toContain('My Tags');
  await screen.press('home-menu');
  await screen.press('new-group');
  // The screen's title, and the group's heading, which says what a group is for.
  expect(screen.texts().filter(text => text === 'Lists')).toHaveLength(2);
  await screen.press('settings-cancel');
  await screen.press('home-menu');
  await screen.press('new-list');
  await screen.type('settings-name', 'Garden');
  await screen.press('settings-save');
  expect(screen.texts()).not.toContain('No lists');
  expect(screen.texts()).toEqual(expect.arrayContaining(['Garden', 'No boards']));
});
