import { act } from 'react';
import { listFixture } from '../../__tests__/helpers/workspaceSource';
import { renderList } from './helpers/listScreen';

/** Spec 11: the magnifying glass opens a bottom search field that filters only this list. */

jest.mock('@expo/ui/swift-ui', () => ({
  List: Object.assign((props: any) => jest.requireActual('react').createElement('List', props), {
    ForEach: ({ data, children }: any) =>
      data.map((item: any) => jest.requireActual('react').cloneElement(children({ item }), { key: item.uid })),
  }),
  Toolbar: 'Toolbar', ZStack: 'ZStack', Button: 'Button', Menu: 'Menu', Text: 'Text', Spacer: 'Spacer',
  HStack: 'HStack', Image: 'Image', VStack: 'VStack', BottomSheet: 'BottomSheet', Form: 'Form', Group: 'Group',
}));
jest.mock('../TaskListToolbar', () => ({ TaskListToolbar: 'Bar' }));
jest.mock('../TaskRow', () => ({ TaskRow: 'Row' }));
jest.mock('../../../ui/components/ListHeading', () => ({ ListHeading: 'Heading', useTitleInBar: () => ({}) }));
jest.mock('../../../ui/components/NoticeAlert', () => ({ NoticeAlert: 'Alert' }));
jest.mock('../../../ui/components/BottomSearchField', () => ({ BottomSearchField: 'Search' }));
jest.mock('../../../ui/components/AddBubble', () => ({
  ...jest.requireActual('../../../ui/components/AddBubble'),
  AddBubble: 'Add',
}));
jest.mock('../details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'Details' }));

async function setup() {
  const fx = await listFixture([
    { uid: 'trip', title: 'Plan trip', sortOrder: 1 },
    { uid: 'hotel', title: 'Book hotel', sortOrder: 1, parentUid: 'trip' },
    { uid: 'rent', title: 'Pay rent', sortOrder: 2 },
  ]);
  const { root, get: find } = await renderList(fx);
  const get = (id: string): any => root.container.queryAll((i) => i.type === id)[0]?.props ?? find(id);
  const rows = () => root.container.queryAll((i) => i.type === 'Row').map((i) => i.props.row.uid);
  return { get, rows, root, controller: fx.source };
}

test('search filters this list, hides the add bubble, and Cancel restores the list', async () => {
  const { get, rows, root } = await setup();
  expect(rows()).toEqual(['trip', 'hotel', 'rent']);
  expect(get('Search')).toBeUndefined();
  expect(get('Add')).toBeDefined();

  await act(async () => get('Bar').onSearch());
  expect(get('Search').query).toBe('');
  expect(get('Add')).toBeUndefined();
  expect(rows()).toEqual(['trip', 'hotel', 'rent']);

  await act(async () => get('Search').onChange('HOTEL'));
  expect(rows()).toEqual(['trip', 'hotel']);

  await act(async () => get('Search').onChange(' '));
  expect(rows()).toEqual(['trip', 'hotel', 'rent']);

  await act(async () => get('Search').onChange('rent'));
  expect(rows()).toEqual(['rent']);
  await act(async () => get('Search').onCancel());
  expect(get('Search')).toBeUndefined();
  expect(get('Add')).toBeDefined();
  expect(rows()).toEqual(['trip', 'hotel', 'rent']);
  await act(async () => root.unmount());
});

test('entering selection closes the search', async () => {
  const { get, rows, root } = await setup();
  await act(async () => get('Bar').onSearch());
  await act(async () => get('Search').onChange('rent'));
  await act(async () => get('Bar').select(true));
  expect(get('Search')).toBeUndefined();
  expect(rows()).toEqual(['trip', 'hotel', 'rent']);
  await act(async () => root.unmount());
});

test('the search button refocuses an open field and keeps its query', async () => {
  const { root, get, rows } = await setup();
  await act(async () => get('Bar').onSearch());
  await act(async () => get('Search').onChange('rent'));
  const field = () => root.container.queryAll((i) => i.type === 'Search')[0];
  const before = field();
  await act(async () => get('Bar').onSearch());
  expect(field()).not.toBe(before); // remounted, so autoFocus applies again
  expect(get('Search').query).toBe('rent');
  expect(rows()).toEqual(['rent']);
  await act(async () => root.unmount());
});

test('search finds subtasks of a collapsed parent', async () => {
  const { get, rows, root, controller } = await setup();
  await act(async () => get('Row').actions.toggleCollapsed('trip'));
  expect(controller.getSnapshot().ui.collapsed.has('trip')).toBe(true);
  expect(rows()).toEqual(['trip', 'rent']);
  await act(async () => get('Bar').onSearch());
  await act(async () => get('Search').onChange('hotel'));
  expect(rows()).toEqual(['trip', 'hotel']);
  await act(async () => get('Search').onCancel());
  expect(rows()).toEqual(['trip', 'rent']); // still collapsed afterwards
  await act(async () => root.unmount());
});

test('Return on a search result opens a visible blank row under it', async () => {
  const { get, rows, root, controller } = await setup();
  await act(async () => get('Bar').onSearch());
  await act(async () => get('Search').onChange('rent'));
  const actions = get('Row').actions;
  await act(async () => actions.startEditing('rent'));
  await act(async () => actions.submitTitle('rent', 'Pay rent'));
  const blank = controller.getSnapshot().ui.editingUid!;
  expect(blank).not.toBe('rent');
  expect(rows()).toEqual(['rent', blank]);
  const row = root.container.queryAll((i) => i.type === 'Row' && i.props.row.uid === blank)[0];
  expect(row.props.isEditing).toBe(true);
  await act(async () => root.unmount());
});
