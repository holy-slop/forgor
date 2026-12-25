import { act } from 'react';
import { createRoot } from 'test-renderer';
import type { VisibleRow } from '../../../model';
import { TaskRow } from '../TaskRow';
import type { RowActions } from '../useRowActions';

/** A row's title button and its held mark (rows are never locked: no "Moving" rows any more). */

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

test('a row has no Moving label', async () => {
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
