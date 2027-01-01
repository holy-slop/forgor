import { act, Fragment, useLayoutEffect, useSyncExternalStore } from 'react';
import { createRoot } from 'test-renderer';

import type { BoardSession } from '../../../data/store/boardSession';
import type { EditableTitleProps } from '../../tasks/EditableTitle';
import { rowKey, useCardEntry, type CardEntry } from '../CardEntry';
import { launchPlan } from './helpers/launch';

const mockFields = new Map<string, EditableTitleProps>();
jest.mock('../../../../modules/native-drag');
jest.mock('../../tasks/EditableTitle', () => ({
  EditableTitle: (props: EditableTitleProps) => { mockFields.set(props.uid, props); return null; },
}));
jest.mock('../../tasks/TaskRowControls', () => ({ CompletionCircle: 'Circle', InfoButton: 'InfoButton' }));
jest.mock('react-native', () => ({
  AppState: { addEventListener: () => ({ remove() {} }) }, PlatformColor: String, useWindowDimensions: () => ({ fontScale: 1 }),
}));
jest.mock('@expo/ui/swift-ui/modifiers', () => new Proxy({}, {
  get: (_, key) => key === 'shapes'
    ? { rectangle: () => 'rectangle', circle: () => 'circle', roundedRectangle: () => 'roundedRectangle' }
    : (value: unknown) => ({ [key]: value }),
}));
jest.mock('@expo/ui/swift-ui', () => new Proxy({
  List: {
    ForEach: ({ data, children, keyExtractor }: any) =>
      data.map((item: unknown) => {
        const { cloneElement } = jest.requireActual('react');
        return cloneElement(children({ item }), { key: keyExtractor(item) });
      }),
  },
}, { get: (obj, key) => Reflect.get(obj, key) ?? key }));

const holder: { entry?: CardEntry; onDelete?: (card: string) => void } = {};

/** The board's use of the entry, for one column: its editor rows (cards render nothing here). */
function Column({ session, columnId }: { session: BoardSession; columnId: string }) {
  const { columns, labels } = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const entry = useCardEntry(session, { accent: 'blue', labels, onDelete: holder.onDelete });
  useLayoutEffect(() => { holder.entry = entry; });
  const column = columns.find(c => c.id === columnId)!;
  return entry.rows(column).map(row => 'id' in row ? null : <Fragment key={rowKey(row)}>{entry.editor(row, column)}</Fragment>);
}

async function open(root: ReturnType<typeof createRoot>, session: BoardSession, columnId: string) {
  await act(async () => root.render(<Column session={session} columnId={columnId} />));
  await act(async () => holder.entry!.start(columnId));
}

test('Backspace in the emptied title of a card asks to delete it, and the title comes back', async () => {
  const { session, columns } = await launchPlan();
  const column = columns.todo;
  const [first, card] = session.cardsOf(column);
  const onDelete = holder.onDelete = jest.fn();
  mockFields.clear();
  const root = createRoot();
  await open(root, session, column);
  await act(async () => holder.entry!.edit(card));
  const field = mockFields.get('deck-1')!;
  field.drafts.set(field.uid, '');
  // Held: it stays where it is.
  let row: unknown;
  await act(async () => { row = field.onBackspaceEmpty(field.uid, undefined, true); });
  expect(row).toEqual({ uid: field.uid, title: '' });
  expect(holder.entry!.active?.uid).toBe(field.uid);
  expect(onDelete).not.toHaveBeenCalled();
  await act(async () => { row = field.onBackspaceEmpty(field.uid); });
  expect(onDelete.mock.calls).toEqual([[card.id]]);
  expect(holder.entry!.active).toBeUndefined();
  field.onBlurTitle(field.uid, '');
  expect(session.card(card.id)!.title).toBe(card.title);
  expect(session.card(first.id)!.title).toBe(first.title);
  await act(async () => root.unmount());
  holder.onDelete = undefined;
});

test.each(['move', 'delete', 'late blur', 'newer blur', 'early blur', 'delete with blur'])('Backspace edit across a change made elsewhere and %s', async action => {
  const { session, columns } = await launchPlan();
  const column = columns.todo;
  const card = session.cardsOf(column).at(-1)!;
  mockFields.clear();
  let root = createRoot();
  await open(root, session, column);
  const blank = mockFields.get('deck-0')!;
  await act(async () => blank.onBackspaceEmpty(blank.uid));
  const field = mockFields.get('deck-1')!;
  expect(field.initialTitle).toBe(card.title);
  if (action !== 'late blur') field.drafts.set(field.uid, 'Edited');
  await act(async () => {
    if (action.startsWith('delete')) session.deleteCard(card.id);
    else session.moveCard(card.id, columns.doing, 0);
  });
  if (action === 'early blur') field.onBlurTitle(field.uid, '');
  await act(async () => {});
  // The card left the column: the entry ended.
  expect(holder.entry!.active).toBeUndefined();
  await act(async () => root.unmount());
  const late = action.endsWith('blur') && action !== 'early blur';
  const expected = late ? 'Final' : 'Edited';
  if (late) field.onBlurTitle(field.uid, expected);
  if (action.startsWith('delete')) {
    expect(session.card(card.id)).toBeUndefined();
    expect(session.getSnapshot().notice).toContain('Add');
    session.clearNotice();
    mockFields.clear();
    root = createRoot();
    await open(root, session, column);
    const recovered = mockFields.get('deck-0')!;
    expect(recovered.initialTitle).toBe(expected);
    await act(async () => recovered.onBlurTitle(recovered.uid, recovered.initialTitle));
    expect(session.getSnapshot().recoveredTitle).toBeUndefined();
    expect(session.cardsOf(column).filter(c => c.title === expected)).toHaveLength(1);
    await act(async () => root.unmount());
  } else {
    expect(session.card(card.id)).toMatchObject({ columnId: columns.doing, title: expected });
  }
});

test.each([false, true])('the draft row has the card row metrics (done column: %s)', async doneColumn => {
  const { session, columns } = await launchPlan({ doneColumn });
  const root = createRoot();
  await open(root, session, columns.todo);
  // The same row as CardRow, so the title does not move when the draft becomes a card.
  const row = root.container.queryAll(i => i.type === 'HStack')[0];
  expect(row.props.alignment).toBe('firstTextBaseline');
  expect(row.props.spacing).toBe(12);
  expect(row.props.modifiers).toContainEqual({ padding: { vertical: 2 } });
  // List view: an empty circle, as the saved card's row has on any board (owner request after stage 4),
  // in the darker grey and moved onto the title line like every leading control (Task 17b).
  expect(row.queryAll(i => i.type === 'Image').map(i => i.props))
    .toEqual([expect.objectContaining({ systemName: 'circle', size: 22, color: 'systemGray2', modifiers: [{ offset: { y: 2 } }] })]);
  await act(async () => root.unmount());
});
