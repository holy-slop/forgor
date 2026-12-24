import { act } from 'react';
import { createRoot } from 'test-renderer';
import { disabled, opacity } from '@expo/ui/swift-ui/modifiers';
import type { VisibleRow } from '../../../model';
import { TaskRow } from '../TaskRow';
import type { RowActions } from '../useRowActions';

/** C6 (decision 9): a row a queued move brings to a list is dimmed, says "Moving" and can't be tapped. */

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
const actions = { readOnly: false, accent: '#FF9500', toggleCompleted: jest.fn(), startEditing: jest.fn() } as unknown as RowActions;

test('a moving row is dimmed, disabled, labelled Moving, and has no title button or swipes', async () => {
  const root = createRoot();
  await act(async () => root.render(<TaskRow row={row} moving isEditing={false} canIndent={false} actions={actions} onInfo={() => {}} />));
  const top = root.container.children[0] as unknown as { type: string; props: { modifiers: unknown[] } };
  expect(top.type).toBe('Group');
  expect(top.props.modifiers).toEqual(expect.arrayContaining([disabled(true), opacity(0.5)]));
  const label = root.container.queryAll((i) => i.props.testID === 'moving-trip')[0];
  expect(label.props.children).toBe('Moving');
  expect(root.container.queryAll((i) => (i.type as unknown) === 'Button' && i.props.testID === 'title-trip')).toEqual([]);
  expect(root.container.queryAll((i) => (i.type as unknown) === 'SwipeActions')).toEqual([]);
  await act(async () => root.unmount());
});

test('an ordinary row is not dimmed', async () => {
  const root = createRoot();
  await act(async () => root.render(<TaskRow row={row} isEditing={false} canIndent={false} actions={actions} />));
  expect(root.container.queryAll((i) => i.props.testID === 'moving-trip')).toEqual([]);
  expect(root.container.queryAll((i) => (i.type as unknown) === 'Button' && i.props.testID === 'title-trip')).toHaveLength(1);
  await act(async () => root.unmount());
});
