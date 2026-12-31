import { act } from 'react';
import { createRoot } from 'test-renderer';

import { createDemoAdapter } from '../../../data/backends/demo';
import { MemoryDeckServer } from '../../../data/deck/memoryServer';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { makeWorkspace } from '../../../data/store/__tests__/fixtures';
import type { Workspace } from '../../../data/workspace';
import { withWorkspace } from '../../__tests__/helpers/withWorkspace';
import { CardDetailsSheet } from '../CardDetailsSheet';

/** Spec 14-16, 19-21: the card details sheet holds a draft and writes it on Done. */

jest.mock('@expo/ui/swift-ui', () => {
  const wrapper = ({ children }: any) => children;
  const Sheet = 'Sheet' as any;
  const Dialog = 'Dialog' as any;
  const AlertView = 'Alert' as any;
  return new Proxy({
    BottomSheet: (props: any) => <Sheet {...props} />,
    // Menu's label is a prop: render it so its testID can be found.
    Menu: ({ label, children }: any) => <>{typeof label === 'string' ? null : label}{children}</>,
    ConfirmationDialog: Object.assign((props: any) => <Dialog {...props} />,
      { Trigger: wrapper, Actions: wrapper, Message: wrapper }),
    Alert: Object.assign((props: any) => (props.isPresented ? <AlertView {...props} /> : null),
      { Trigger: () => null, Actions: wrapper, Message: wrapper }),
    useNativeState: (value: string) => jest.requireActual('react').useRef({ value }).current,
  }, { get: (obj, key: string) => Reflect.get(obj, key) ?? key });
});
jest.mock('@expo/ui/swift-ui/modifiers', () => new Proxy({}, {
  get: (_, name: string) => name === 'shapes'
    ? { rectangle: () => 'rectangle', circle: () => 'circle', roundedRectangle: () => 'roundedRectangle' }
    : (...args: unknown[]) => ({ name, args }),
}));
jest.mock('react-native', () => ({
  useWindowDimensions: () => ({ fontScale: 1 }), PlatformColor: String,
}));
jest.mock('../../../platform/clipboard', () => ({ copyText: jest.fn() }));
jest.mock('../../../ui/components/NoticeAlert', () => ({ NoticeAlert: 'Notice' }));
jest.mock('../../tasks/TaskRowControls', () => ({ CompletionCircle: 'Circle' }));
jest.mock('../../tasks/details/DueDatePicker', () => ({ DueDatePicker: 'Due' }));
jest.mock('../../../ui/details/TagCombobox', () => ({ TagCombobox: 'Tags' }));
jest.mock('../CardDescriptionField', () => ({ CardDescriptionField: 'Description' }));
jest.mock('../CardComments', () => ({
  Comments: 'Comments',
  useDiscussion: () => ({ comments: [], send: () => true, draft: { read: () => '', write() {}, subscribe: () => () => {} } }),
}));

type Node = { type: unknown; props: Record<string, any> };
let view: ReturnType<typeof createRoot>;
const byId = (id: string) => view.container.queryAll((i: Node) => i.props.testID === id)[0]?.props;
const byType = (type: string) => view.container.queryAll((i: Node) => i.type === type)[0]?.props;
const sheet = () => byType('Sheet');
const dismissDisabled = () => {
  const [stack] = view.container.queryAll((i: Node) =>
    (i.props.modifiers ?? []).some((m: { name: string }) => m.name === 'interactiveDismissDisabled'));
  return stack.props.modifiers.find((m: { name: string }) => m.name === 'interactiveDismissDisabled').args[0];
};

const LABELS = [{ title: 'To review', color: '317CCC' }, { title: 'Bug', color: 'FF0000' }];

async function setup({ doneColumn = false, description = 'original', labels = LABELS, applied = [] as string[],
  meta = undefined as LocalMeta | undefined, synced = false, before = undefined as ((workspace: Workspace, ids: Record<string, string>) => Promise<void>) | undefined } = {}) {
  const { workspace, ids } = await makeWorkspace({
    boards: [{
      title: 'Board', labels,
      columns: [
        { title: 'Todo', cards: [{ title: 'Card', description, due: '2026-12-24T09:00:00.000Z' }] },
        { title: 'Doing' },
        ...(doneColumn ? [{ title: 'Done' }] : []),
      ],
    }],
  });
  const id = ids.Card;
  workspace.store.transact((tx) => {
    tx.put('boards', ids.Board, { ...tx.get('boards', ids.Board)!.data, color: '0082C9' });
    tx.put('cards', id, { ...tx.get('cards', id)!.data, labelIds: applied.map((title) => ids[title]) });
    if (doneColumn) tx.put('columns', ids.Done, { ...tx.get('columns', ids.Done)!.data, isDoneColumn: true });
  });
  // A board that syncs may archive its cards; one kept only on the device has no archive.
  if (synced) workspace.store.setSync('boards', ids.Board, { backend: 'deck' });
  await before?.(workspace, ids);
  const session = workspace.boardSession(ids.Board);
  const onClose = jest.fn();
  const writes = {
    updateCard: jest.spyOn(session, 'updateCard'),
    assignLabel: jest.spyOn(session, 'assignLabel'),
    unassignLabel: jest.spyOn(session, 'unassignLabel'),
    setDone: jest.spyOn(session, 'setDone'),
    moveCardToColumnEnd: jest.spyOn(session, 'moveCardToColumnEnd'),
    archiveCard: jest.spyOn(session, 'archiveCard'),
    deleteCard: jest.spyOn(session, 'deleteCard'),
  };
  view = createRoot();
  const open = () => act(async () => view.render(withWorkspace(workspace,
    <CardDetailsSheet key={Math.random()} session={session} cardId={id} onClose={onClose} meta={meta} />)));
  await open();
  return { workspace, session, ids, id, todo: ids.Todo, doing: ids.Doing, onClose, writes, open };
}

const press = (id: string) => act(async () => byId(id).onPress());
const writesMade = (writes: Record<string, jest.SpyInstance>) =>
  Object.entries(writes).filter(([, spy]) => spy.mock.calls.length > 0).map(([name]) => name);

afterEach(async () => {
  await act(async () => view.unmount());
});

test('Done with no changes calls no session writes', async () => {
  const { session, id, writes, onClose } = await setup();
  const before = session.card(id);
  expect(dismissDisabled()).toBe(false);
  await press('card-done');
  expect(writesMade(writes)).toEqual([]);
  expect(session.card(id)).toBe(before);
  expect(sheet().isPresented).toBe(false);
  await act(async () => sheet().onDismiss());
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('Cancel after changing column and done writes nothing', async () => {
  const { session, id, todo, doing, writes, onClose } = await setup();
  await press('card-column-' + doing);
  expect(byId('card-column').children).toBeDefined();
  await act(async () => byId('card-complete').onToggle());
  expect(byId('card-complete').completed).toBe(true);
  // Dirty: swipe-down is blocked and Cancel asks first.
  expect(dismissDisabled()).toBe(true);
  await press('card-cancel');
  expect(byType('Dialog').isPresented).toBe(true);
  await press('card-discard');
  expect(writesMade(writes)).toEqual([]);
  expect(session.card(id)).toMatchObject({ columnId: todo, done: null });
  expect(sheet().isPresented).toBe(false);
  await act(async () => sheet().onDismiss());
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('Cancel with no changes closes at once', async () => {
  const { writes } = await setup();
  await press('card-cancel');
  expect(byType('Dialog').isPresented).toBe(false);
  expect(sheet().isPresented).toBe(false);
  expect(writesMade(writes)).toEqual([]);
});

test('Done applies title then move', async () => {
  const { session, id, doing, writes } = await setup();
  await act(async () => byId('card-title').onTextChange('Renamed'));
  await press('card-column-' + doing);
  expect(dismissDisabled()).toBe(true);
  await press('card-done');
  expect(writes.updateCard).toHaveBeenCalledWith(id, { title: 'Renamed' });
  expect(writes.moveCardToColumnEnd).toHaveBeenCalledWith(id, doing);
  expect(writes.updateCard.mock.invocationCallOrder[0]).toBeLessThan(writes.moveCardToColumnEnd.mock.invocationCallOrder[0]);
  expect(writesMade(writes)).toEqual(['updateCard', 'moveCardToColumnEnd']);
  expect(session.card(id)).toMatchObject({ title: 'Renamed', columnId: doing });
  expect(sheet().isPresented).toBe(false);
});

test('the title field strips Return, ends editing and keeps the sheet open', async () => {
  const { writes } = await setup();
  const title = byId('card-title');
  expect(title.modifiers).toContainEqual({ name: 'textInputAutocapitalization', args: ['never'] });
  await act(async () => title.onTextChange('Renamed\n'));
  expect(title.text.value).toBe('Renamed');
  expect(sheet().isPresented).toBe(true);
  await press('card-done');
  expect(writes.updateCard).toHaveBeenCalledWith(expect.any(String), { title: 'Renamed' });
});

test('complete circle hidden on boards with a done column', async () => {
  await setup({ doneColumn: true });
  expect(byId('card-complete')).toBeUndefined();
  await act(async () => view.unmount());
  const { id, writes } = await setup();
  const circle = byId('card-complete');
  expect(circle).toMatchObject({ completed: false, label: 'Mark as Done' });
  // Like a row, the title row aligns on the first baseline, so the circle centres on the first line (Task 17b).
  const titleRow = view.container.queryAll((i: Node) => i.type === 'HStack'
    && (i as typeof view.container).queryAll((c: Node) => c.props.testID === 'card-complete').length > 0)[0];
  expect(titleRow.props.alignment).toBe('firstTextBaseline');
  await act(async () => circle.onToggle());
  expect(byId('card-complete').label).toBe('Mark as Not Done');
  await press('card-done');
  expect(writes.setDone).toHaveBeenCalledWith(id, true);
});

test('the Column row shows the board colour, the column and every column of the board', async () => {
  const { todo, doing } = await setup({ doneColumn: true });
  const badge = view.container.queryAll((i: Node) => i.type === 'Image' && i.props.systemName === 'rectangle.stack')[0];
  expect(badge.props.modifiers).toContainEqual({ name: 'background', args: ['#0082C9', 'circle'] });
  expect(view.container.queryAll((i: Node) => i.type === 'Text' && i.props.children === 'Todo').length).toBeGreaterThan(0);
  expect(byId('card-column-' + todo)).toBeDefined();
  expect(byId('card-column-' + doing)).toBeDefined();
});

test('sections follow the task sheet order', async () => {
  await setup({ synced: true });
  const order = view.container.queryAll((i: Node) =>
    ['Circle', 'Description', 'Due', 'Tags', 'Comments'].includes(i.type as string) ||
    ['card-title', 'card-column', 'archive-card', 'delete-card'].includes(i.props.testID))
    .map((i: Node) => i.props.testID ?? i.type);
  expect(order).toEqual(['card-complete', 'card-title', 'Description', 'Due', 'card-labels', 'Comments', 'card-column',
    'archive-card', 'delete-card']);
});

// Stage 5 feedback: the Columns ••• menu is gone; Archive and Delete live in the sheet again, with
// the Column row, each with a leading badge like the Column row's.
test('Archive and Delete sit below the Column row in its section, each with an icon badge', async () => {
  await setup({ synced: true });
  const section = view.container.queryAll((i) => i.type === 'Section'
    && i.queryAll((j) => j.props.testID === 'card-column').length > 0)[0];
  expect(section.queryAll((i) => ['card-column', 'archive-card', 'delete-card'].includes(i.props.testID))
    .map((i) => i.props.testID)).toEqual(['card-column', 'archive-card', 'delete-card']);
  const badge = (id: string) => section.queryAll((i) => i.props.testID === id)[0]
    .queryAll((i) => i.type === 'Image')[0]?.props;
  // The Column row's badge: a white glyph on a 30 pt circle.
  expect(badge('archive-card')).toMatchObject({ systemName: 'archivebox', color: '#FFFFFF', size: 17 });
  expect(badge('archive-card').modifiers).toContainEqual({ name: 'frame', args: [{ width: 30, height: 30 }] });
  expect(badge('delete-card')).toMatchObject({ systemName: 'trash', color: '#FFFFFF', size: 17 });
  expect(badge('delete-card').modifiers).toContainEqual({ name: 'background', args: ['#FF3B30', 'circle'] });
  expect(byId('delete-card').role).toBe('destructive');
  expect(byId('archive-card').modifiers).toContainEqual({ name: 'accessibilityLabel', args: ['Archive card'] });
  expect(byId('delete-card').modifiers).toContainEqual({ name: 'accessibilityLabel', args: ['Delete card'] });
});

test('a card of a board kept only on the device offers Delete Card but no Archive Card', async () => {
  await setup();
  expect(byId('archive-card')).toBeUndefined();
  expect(byId('delete-card')).toBeDefined();
});

test('due date goes through the picker adapters and is written on Done', async () => {
  const { id, writes } = await setup();
  const due = byType('Due');
  expect(due.value).toBe('2026-12-24T09:00:00.000Z');
  await act(async () => due.onChange(undefined));
  await press('card-done');
  expect(writes.updateCard).toHaveBeenCalledWith(id, { due: null });
});

test('labels map to titles; matching ignores case and spaces', async () => {
  const { session, id, writes } = await setup();
  const { labels } = session.getSnapshot();
  const review = labels.find((l) => l.title === 'To review')!;
  const bug = labels.find((l) => l.title === 'Bug')!;
  const tags = byType('Tags');
  expect(tags.applied).toEqual([]);
  expect(tags.testID).toBe('card-labels');
  expect(tags.options('')).toEqual(expect.arrayContaining(['To review', 'Bug']));
  expect(tags.color(' to REVIEW ')).toBe('#317CCC');
  await act(async () => tags.onChange([' to REVIEW ', 'Bug']));
  expect(byType('Tags').applied).toEqual(['To review', 'Bug']);
  await act(async () => byType('Tags').onChange(['Bug']));
  await press('card-done');
  expect(writes.assignLabel).toHaveBeenCalledWith(id, bug.id);
  expect(writes.assignLabel).not.toHaveBeenCalledWith(id, review.id);
  expect(writes.unassignLabel).not.toHaveBeenCalled();
});

test('the card sheet calls Deck labels tags', async () => {
  await setup();
  const section = view.container.queryAll((i) => i.type === 'Section'
    && i.queryAll((j) => j.type === 'Tags').length > 0)[0];
  expect(section.props.title).toBe('Tags');
  expect(byType('Tags').placeholder).toBe('Add Tag');
});

test('a new tag name opens the New Tag page prefilled; the label joins the draft', async () => {
  const { session, id, writes } = await setup();
  await act(async () => byType('Tags').onCreate('Fresh'));
  expect(byId('new-label-title').text.value).toBe('Fresh');
  await press('create-card-label');
  const created = session.getSnapshot().labels.find((l) => l.title === 'Fresh')!;
  expect(created).toBeDefined();
  expect(byType('Tags').applied).toEqual(['Fresh']);
  // Assigning waits for Done.
  expect(writes.assignLabel).not.toHaveBeenCalled();
  await press('card-done');
  expect(writes.assignLabel).toHaveBeenCalledTimes(1);
  expect(writes.assignLabel).toHaveBeenCalledWith(id, created.id);
  expect(session.card(id)!.labelIds).toEqual([created.id]);
});

test('several new tags at once get their New Tag pages one after another, each once', async () => {
  const { session, id } = await setup();
  const page = () => view.container.queryAll((i: Node) => i.type === 'Sheet').at(-1)!.props;
  await act(async () => ['Fresh', 'Soon', 'fresh', 'Later'].forEach((name) => byType('Tags').onCreate(name)));
  expect(byId('new-label-title').text.value).toBe('Fresh');
  await press('create-card-label');
  expect(page().isPresented).toBe(false);
  // Until the last one is dealt with, the card's sheet stays.
  await press('card-done');
  expect(sheet().isPresented).toBe(true);
  await act(async () => page().onDismiss());
  expect(page().isPresented).toBe(true);
  expect(byId('new-label-title').text.value).toBe('Soon');
  await press('cancel-new-label');
  await act(async () => page().onDismiss());
  expect(byId('new-label-title').text.value).toBe('Later');
  await press('create-card-label');
  // The page still slides away.
  await press('card-done');
  expect(sheet().isPresented).toBe(false);
  const { labels } = session.getSnapshot();
  expect(session.card(id)!.labelIds.map((label) => labels.find((l) => l.id === label)!.title)).toEqual(['Fresh', 'Later']);
});

test('a new tag that comes in the moment the page closes gets its own page, which closes', async () => {
  await setup();
  const page = () => view.container.queryAll((i: Node) => i.type === 'Sheet').at(-1)!.props;
  await act(async () => byType('Tags').onCreate('Fresh'));
  await act(async () => {
    byId('cancel-new-label').onPress();
    byType('Tags').onCreate('Soon');
  });
  expect(page().isPresented).toBe(true);
  expect(byId('new-label-title').text.value).toBe('Soon');
  await press('cancel-new-label');
  expect(page().isPresented).toBe(false);
});

test.each(['cancel-new-label', 'create-card-label'])('a second tap on %s while the page slides away is not for the next new tag', async (id) => {
  const { session } = await setup();
  const page = () => view.container.queryAll((i: Node) => i.type === 'Sheet').at(-1)!.props;
  await act(async () => ['Fresh', 'Soon', 'Later'].forEach((name) => byType('Tags').onCreate(name)));
  for (const name of ['Fresh', 'Soon', 'Later']) {
    expect(byId('new-label-title').text.value).toBe(name);
    const tap = byId(id).onPress;
    // One before anything is drawn, one after it. iOS also tells that the page is no longer shown.
    await act(async () => { tap(); tap(); });
    await press(id);
    await act(async () => page().onIsPresentedChange(false));
    await act(async () => page().onDismiss());
  }
  expect(page().isPresented).toBe(false);
  expect(session.getSnapshot().labels.map((l) => l.title).sort())
    .toEqual(['Bug', 'To review', ...(id === 'create-card-label' ? ['Fresh', 'Later', 'Soon'] : [])].sort());
  await press('card-done');
  expect(sheet().isPresented).toBe(false);
});

test('the description is written only on Done, against the text captured at open', async () => {
  const { workspace, session, id, writes } = await setup();
  const field = byType('Description');
  expect(field).toMatchObject({ markdown: 'original', draft: 'original' });
  // The card changes elsewhere while the sheet is open.
  await act(async () => session.updateCard(id, { description: 'elsewhere' }));
  writes.updateCard.mockClear();
  await act(async () => field.onChange('  *mine*\r\n'));
  expect(byType('Description').draft).toBe('  *mine*\r\n');
  expect(dismissDisabled()).toBe(true);
  expect(writes.updateCard).not.toHaveBeenCalled();
  await act(async () => byType('Description').onBlur?.());
  expect(writes.updateCard).not.toHaveBeenCalled();
  await press('card-done');
  expect(writes.updateCard).toHaveBeenCalledWith(id, { description: '  *mine*\r\n' });
  expect(writesMade(writes)).toEqual(['updateCard']);
  expect(workspace.store.getState().tables.cards.get(id)!.data.description).toBe('  *mine*\r\n');
});

test.each(['archive', 'delete'] as const)('%s acts after its alert and closes without applying the draft', async (action) => {
  const { session, id, writes, onClose } = await setup({ synced: true });
  await act(async () => byId('card-title').onTextChange('Renamed'));
  await act(async () => byType('Description').onChange('typed'));
  await press(action + '-card');
  expect(byType('Alert').title).toBe((action === 'archive' ? 'Archive' : 'Delete') + ' card?');
  expect(writesMade(writes)).toEqual([]);
  await press('confirm-remove-card');
  expect(writesMade(writes)).toEqual([action === 'archive' ? 'archiveCard' : 'deleteCard']);
  expect(writes[action === 'archive' ? 'archiveCard' : 'deleteCard']).toHaveBeenCalledWith(id);
  expect(byType('Alert')).toBeUndefined();
  expect(sheet().isPresented).toBe(false);
  // Done after the removal (a late tap) still writes nothing.
  await press('card-done');
  await act(async () => sheet().onDismiss());
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(writesMade(writes)).toEqual([action === 'archive' ? 'archiveCard' : 'deleteCard']);
  if (action === 'archive') expect(session.card(id)).toMatchObject({ archived: true, title: 'Card', description: 'original' });
  else expect(session.card(id)).toBeUndefined();
});

test('cancelling the Archive or Delete alert keeps the sheet and its draft', async () => {
  const { writes } = await setup();
  await act(async () => byId('card-title').onTextChange('Renamed'));
  await press('delete-card');
  expect(byType('Alert').title).toBe('Delete card?');
  await press('cancel-remove-card');
  expect(byType('Alert')).toBeUndefined();
  expect(sheet().isPresented).toBe(true);
  expect(writesMade(writes)).toEqual([]);
  await press('card-done');
  expect(writesMade(writes)).toEqual(['updateCard']);
});

test('a card that is gone shows a Close button and disables Done', async () => {
  const { session, id, onClose } = await setup();
  await act(async () => session.deleteCard(id));
  expect(session.card(id)).toBeUndefined();
  expect(byId('card-done').modifiers).toContainEqual({ name: 'disabled', args: [true] });
  await press('card-close');
  expect(sheet().isPresented).toBe(false);
  await act(async () => sheet().onDismiss());
  expect(onClose).toHaveBeenCalled();
});

test('a card that is gone offers its unsent comment for Copy', async () => {
  const { workspace, session, id } = await setup();
  await act(async () => session.setCommentDraft(id, 'half a thought'));
  // The card goes elsewhere (another device's delete arriving): the draft stays behind.
  await act(async () => workspace.store.transact((tx) => tx.remove('cards', id)));
  expect(byId('card-close')).toBeDefined();
  await press('copy-unsent-comment');
  expect(jest.requireMock('../../../platform/clipboard').copyText).toHaveBeenCalledWith('half a thought');
});

test('an open card watches its comments and stops on close', async () => {
  const watches: { cardId: string; release: jest.Mock }[] = [];
  const { id, session, workspace, open } = await setup({
    before: async (workspace, ids) => {
      workspace.store.transact((tx) => tx.put('cards', 'second', { ...tx.get('cards', ids.Card)!.data, id: 'second', title: 'Second' }));
      jest.spyOn(workspace, 'watchComments').mockImplementation((cardId) => {
        const release = jest.fn();
        watches.push({ cardId, release });
        return release;
      });
    },
  });
  expect(watches.map((w) => w.cardId)).toEqual([id]);
  expect(watches[0].release).not.toHaveBeenCalled();
  // Done closes the sheet: the watch ends at once, before the sheet has gone.
  await press('card-done');
  expect(sheet().isPresented).toBe(false);
  expect(watches[0].release).toHaveBeenCalledTimes(1);
  await act(async () => sheet().onDismiss());
  expect(watches).toHaveLength(1);

  // Opened again: a new watch. Another card in its place: that card's watch, the first one ended.
  await open();
  expect(watches.map((w) => w.cardId)).toEqual([id, id]);
  await act(async () => view.render(withWorkspace(workspace,
    <CardDetailsSheet session={session} cardId="second" onClose={jest.fn()} />)));
  expect(watches.map((w) => w.cardId)).toEqual([id, id, 'second']);
  expect(watches[1].release).toHaveBeenCalledTimes(1);
  // Leaving the screen ends it too.
  await act(async () => view.unmount());
  expect(watches[2].release).toHaveBeenCalledTimes(1);
  expect(watches.every((w) => w.release.mock.calls.length === 1)).toBe(true);
  view = createRoot();
});

test('a board without comment support hides the comments section', async () => {
  const deviceBoard = await setup();
  expect(byType('Comments')).toBeDefined();
  deviceBoard.workspace.dispose();
  await act(async () => view.unmount());

  const deck = new MemoryDeckServer();
  const adapter = createDemoAdapter({ deck });
  const boards = adapter.boards!;
  const { workspace } = await setup({
    before: async (workspace, ids) => {
      await workspace.connect({ ...adapter, boards: { ...boards, supports: { ...boards.supports, comments: false } } });
      workspace.setLocation('board', ids.Board, 'demo');
    },
  });
  try {
    expect(byType('Comments')).toBeUndefined();
    // Only the section: the rest of the sheet stays.
    expect(byId('card-title')).toBeDefined();
    expect(byId('card-column')).toBeDefined();
    // Signed out, nothing says the backend lacks comments: the section shows again.
    await act(async () => workspace.disconnect());
    expect(byType('Comments')).toBeDefined();
  } finally {
    await workspace.disconnect();
    workspace.dispose();
  }
});

test('no card id renders nothing', async () => {
  const { session, workspace } = await setup();
  await act(async () => view.render(withWorkspace(workspace, <CardDetailsSheet session={session} cardId={null} onClose={jest.fn()} />)));
  expect(sheet()).toBeUndefined();
});

describe('labels that differ only in case', () => {
  const variants = [{ title: 'Bug', color: 'FF0000' }, { title: 'bug', color: '00FF00' }, { title: 'X', color: '0000FF' }];
  const applied = () => byType('Tags').applied;

  test('Done with no change writes nothing', async () => {
    const { writes } = await setup({ labels: variants, applied: ['Bug', 'bug'] });
    expect(applied()).toEqual(['Bug', 'bug']);
    await act(async () => byType('Tags').onChange(['Bug', 'bug']));
    expect(dismissDisabled()).toBe(false);
    await press('card-done');
    expect(writesMade(writes)).toEqual([]);
  });

  test('with both applied, adding X only assigns X', async () => {
    const { ids, id, writes } = await setup({ labels: variants, applied: ['Bug', 'bug'] });
    await act(async () => byType('Tags').onChange(['Bug', 'bug', 'X']));
    expect(applied()).toEqual(['Bug', 'bug', 'X']);
    await press('card-done');
    expect(writesMade(writes)).toEqual(['assignLabel']);
    expect(writes.assignLabel).toHaveBeenCalledWith(id, ids.X);
  });

  test('with only "bug" applied, another change keeps it', async () => {
    const { ids, id, writes } = await setup({ labels: variants, applied: ['bug'] });
    expect(applied()).toEqual(['bug']);
    await act(async () => byType('Tags').onChange(['bug', 'X']));
    expect(applied()).toEqual(['bug', 'X']);
    await press('card-done');
    expect(writesMade(writes)).toEqual(['assignLabel']);
    expect(writes.assignLabel).toHaveBeenCalledWith(id, ids.X);
  });

  test('removing the "Bug" pill removes that label, and "bug" can be picked beside "Bug"', async () => {
    const { ids, id, writes } = await setup({ labels: variants, applied: ['Bug', 'bug'] });
    await act(async () => byType('Tags').onChange(['bug']));
    await press('card-done');
    expect(writesMade(writes)).toEqual(['unassignLabel']);
    expect(writes.unassignLabel).toHaveBeenCalledWith(id, ids.Bug);
    await act(async () => view.unmount());

    const second = await setup({ labels: variants, applied: ['Bug'] });
    expect(byType('Tags').options('')).toEqual(['bug', 'X']);
    await act(async () => byType('Tags').onChange(['Bug', 'bug']));
    await press('card-done');
    expect(writesMade(second.writes)).toEqual(['assignLabel']);
    expect(second.writes.assignLabel).toHaveBeenCalledWith(second.id, second.ids.bug);
  });
});

test('recently used labels come first, and Done records the labels newly applied', async () => {
  const meta = new LocalMeta(new MemoryKeyValueStore());
  await meta.noteTagsUsed(['a task tag']);
  await meta.noteLabelsUsed(['Bug', 'Elsewhere']);
  const labels = [...LABELS, { title: 'Docs', color: '00AA00' }];
  const { session } = await setup({ meta, labels });
  const review = session.getSnapshot().labels.find((l) => l.title === 'To review')!;
  const docs = session.getSnapshot().labels.find((l) => l.title === 'Docs')!;
  expect(byType('Tags').options('')).toEqual(['Bug', 'Docs', 'To review']);
  await act(async () => byType('Tags').onChange(['Docs', 'To review']));
  await press('card-done');
  await act(async () => {});
  expect(await meta.getRecentLabels()).toEqual(['To review', 'Docs', 'Elsewhere', 'Bug']);
  expect(await meta.getRecentTags()).toEqual(['a task tag']);
  expect([review.title, docs.title]).toEqual(['To review', 'Docs']);
});
