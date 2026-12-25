import { act } from 'react';
import { createRoot } from 'test-renderer';
import { opacity } from '@expo/ui/swift-ui/modifiers';
import type { VisibleRow } from '../../../model';
import { TaskRow } from '../TaskRow';
import { stillMoving } from '../../smart/Results';
import type { RowActions } from '../useRowActions';

/**
 * C6 (decision 9 in docs/conflicts.md): a row a queued move brings to a list is dimmed and says
 * "Moving"; tapping or swiping it says it is still moving; it can be selected (to move it on).
 * Only smart results still show moving rows (the old account store's moving locks).
 */

jest.mock('@expo/ui/swift-ui', () => new Proxy({}, { get: (_, key) => key }));
jest.mock('../../../platform/openLinkNatively', () => ({ openLinkNatively: jest.fn() }));
jest.mock('../EditableTitle', () => ({ EditableTitle: 'EditableTitle' }));
jest.mock('../TaskSwipeActions', () => ({ TaskSwipeActions: 'Swipes' }));

const row: VisibleRow = {
  uid: 'trip',
  depth: 0,
  hasChildren: false,
  isCollapsed: false,
  task: { uid: 'trip', title: 'Plan trip', tags: [], completed: false, sortOrder: 1 },
};
const actions = { readOnly: false, accent: '#FF9500', toggleCompleted: jest.fn(), startEditing: jest.fn(), remove: jest.fn() } as unknown as RowActions;
const byId = (root: ReturnType<typeof createRoot>, id: string) => root.container.queryAll((i) => i.props.testID === id)[0];

test('a moving row is dimmed and labelled Moving; a tap, the check or a swipe says it is still moving', async () => {
  const note = jest.fn();
  const root = createRoot();
  const moving = { ...actions, ...stillMoving(note) };
  await act(async () => root.render(<TaskRow row={row} moving isEditing={false} canIndent={false} actions={moving} onInfo={() => {}} />));
  expect(root.container.queryAll((i) => (i.type as unknown) === 'HStack')[0].props.modifiers).toEqual(
    expect.arrayContaining([opacity(0.5)]),
  );
  expect(byId(root, 'moving-trip').props.children).toBe('Moving');
  await act(async () => byId(root, 'title-trip').props.onPress());
  await act(async () => byId(root, 'check-trip').props.onPress());
  const swipes = root.container.queryAll((i) => (i.type as unknown) === 'Swipes')[0];
  await act(async () => swipes.props.actions.remove('trip'));
  expect(note).toHaveBeenCalledTimes(3);
  for (const fn of [actions.startEditing, actions.toggleCompleted, actions.remove]) expect(fn).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});

test('a moving row can be selected', async () => {
  const onSelect = jest.fn();
  const root = createRoot();
  await act(async () =>
    root.render(<TaskRow row={row} moving isEditing={false} canIndent={false} actions={{ ...actions, ...stillMoving(jest.fn()) }} onSelect={onSelect} />),
  );
  await act(async () => byId(root, 'select-trip').props.onPress());
  expect(onSelect).toHaveBeenCalledWith('trip');
  await act(async () => root.unmount());
});

test('an ordinary row is not dimmed', async () => {
  const root = createRoot();
  await act(async () => root.render(<TaskRow row={row} isEditing={false} canIndent={false} actions={actions} />));
  expect(root.container.queryAll((i) => i.props.testID === 'moving-trip')).toEqual([]);
  expect(root.container.queryAll((i) => (i.type as unknown) === 'Button' && i.props.testID === 'title-trip')).toHaveLength(1);
  await act(async () => root.unmount());
});

test('a row waiting on a conflict shows the warning mark; others do not (F1)', async () => {
  const root = createRoot();
  await act(async () => root.render(<TaskRow row={row} held isEditing={false} canIndent={false} actions={actions} />));
  expect(byId(root, 'held-task-trip')?.props.systemName).toBe('exclamationmark.triangle');
  await act(async () => root.render(<TaskRow row={row} isEditing={false} canIndent={false} actions={actions} />));
  expect(byId(root, 'held-task-trip')).toBeUndefined();
  await act(async () => root.unmount());
});
