import { act } from 'react';
import { createRoot } from 'test-renderer';

import { DeckBoardController, MemoryDeckStore } from '../../../data/deck';
import { gatedDeckServer } from '../../../data/deck/__tests__/helpers/gates';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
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
  useDiscussion: () => ({ comments: [], failed: false, busy: false, reload: async () => {}, send: async () => true }),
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

async function setup({ doneColumn = false, description = 'original', labels = LABELS, labelIds = [] as number[],
  meta = undefined as LocalMeta | undefined } = {}) {
  const server = gatedDeckServer({ user: { uid: 'a', displayName: 'A' } });
  const boardId = server.addBoard({ title: 'Board', color: '0082C9', labels });
  const todo = server.addStack(boardId, { title: 'Todo', order: 0 });
  const doing = server.addStack(boardId, { title: 'Doing', order: 1 });
  if (doneColumn) server.addStack(boardId, { title: 'Done', order: 2, isDoneColumn: true });
  const id = server.addCard(todo, { title: 'Card', description, order: 0, duedate: '2026-12-24T09:00:00+00:00', labelIds });
  const store = new MemoryDeckStore(server);
  const controller = new DeckBoardController(store, (await store.listBoards())[0]);
  await controller.refresh();
  const onClose = jest.fn();
  const writes = {
    updateCard: jest.spyOn(controller, 'updateCard'),
    saveDescription: jest.spyOn(controller, 'saveDescription'),
    assignLabel: jest.spyOn(controller, 'assignLabel'),
    unassignLabel: jest.spyOn(controller, 'unassignLabel'),
    setDone: jest.spyOn(controller, 'setDone'),
    moveCardToStackEnd: jest.spyOn(controller, 'moveCardToStackEnd'),
    archiveCard: jest.spyOn(controller, 'archiveCard'),
    deleteCard: jest.spyOn(controller, 'deleteCard'),
  };
  view = createRoot();
  const open = () => act(async () => view.render(
    <CardDetailsSheet key={Math.random()} controller={controller} cardId={id} onClose={onClose} meta={meta} />));
  await open();
  return { server, controller, id, todo, doing, onClose, writes, open };
}

const press = (id: string) => act(async () => byId(id).onPress());
const writesMade = (writes: Record<string, jest.SpyInstance>) =>
  Object.entries(writes).filter(([, spy]) => spy.mock.calls.length > 0).map(([name]) => name);

afterEach(async () => {
  await act(async () => view.unmount());
});

test('Done with no changes calls no controller writes', async () => {
  const { server, controller, writes, onClose } = await setup();
  expect(dismissDisabled()).toBe(false);
  await press('card-done');
  expect(writesMade(writes)).toEqual([]);
  await act(async () => controller.flush());
  expect(server.calls.filter((call) => !call.startsWith('GET'))).toEqual([]);
  expect(sheet().isPresented).toBe(false);
  await act(async () => sheet().onDismiss());
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('Cancel after changing column and done writes nothing', async () => {
  const { server, controller, id, todo, doing, writes, onClose } = await setup();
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
  await act(async () => controller.flush());
  expect(server.card(id)).toMatchObject({ stackId: todo, done: null });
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
  const { server, controller, id, doing, writes } = await setup();
  await act(async () => byId('card-title').onTextChange('Renamed'));
  await press('card-column-' + doing);
  expect(dismissDisabled()).toBe(true);
  await press('card-done');
  expect(writes.updateCard).toHaveBeenCalledWith(id, { title: 'Renamed' });
  expect(writes.moveCardToStackEnd).toHaveBeenCalledWith(id, doing);
  expect(writes.updateCard.mock.invocationCallOrder[0]).toBeLessThan(writes.moveCardToStackEnd.mock.invocationCallOrder[0]);
  expect(writesMade(writes)).toEqual(['updateCard', 'moveCardToStackEnd']);
  await act(async () => controller.flush());
  expect(server.card(id)).toMatchObject({ title: 'Renamed', stackId: doing });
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
  expect(writes.updateCard).toHaveBeenCalledWith(expect.any(Number), { title: 'Renamed' });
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
  await setup();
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
  await setup();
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

test('due date goes through the picker adapters and is written on Done', async () => {
  const { id, writes } = await setup();
  const due = byType('Due');
  expect(due.value).toBe('2026-12-24T09:00:00.000Z');
  await act(async () => due.onChange(undefined));
  await press('card-done');
  expect(writes.updateCard).toHaveBeenCalledWith(id, { duedate: null });
});

test('labels map to titles; matching ignores case and spaces', async () => {
  const { controller, id, writes } = await setup();
  const [review, bug] = controller.getSnapshot().board.labels;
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
  const { controller, id, writes } = await setup();
  await act(async () => byType('Tags').onCreate('Fresh'));
  expect(byId('new-label-title').text.value).toBe('Fresh');
  await press('create-card-label');
  const created = controller.getSnapshot().board.labels.find((l) => l.title === 'Fresh')!;
  expect(created).toBeDefined();
  expect(byType('Tags').applied).toEqual(['Fresh']);
  // Assigning waits for Done.
  expect(writes.assignLabel).not.toHaveBeenCalled();
  await press('card-done');
  expect(writes.assignLabel).toHaveBeenCalledTimes(1);
  const [card, label] = writes.assignLabel.mock.calls[0];
  expect([card, controller.resolveId(label)]).toEqual([id, controller.resolveId(created.id)]);
  await act(async () => controller.flush());
  expect(controller.card(id)!.labels.map((l) => l.title)).toEqual(['Fresh']);
});

test('the description is written only on Done, against the server text captured at open', async () => {
  const { server, controller, id, writes } = await setup();
  const field = byType('Description');
  expect(field).toMatchObject({ markdown: 'original', draft: 'original' });
  // The card changes on the server while the sheet is open.
  server.tamper(id, { description: 'elsewhere' });
  await act(async () => field.onChange('  *mine*\r\n'));
  expect(byType('Description').draft).toBe('  *mine*\r\n');
  expect(dismissDisabled()).toBe(true);
  expect(writes.saveDescription).not.toHaveBeenCalled();
  await act(async () => byType('Description').onBlur?.());
  expect(writes.saveDescription).not.toHaveBeenCalled();
  await act(async () => controller.refresh());
  await press('card-done');
  expect(writes.saveDescription).toHaveBeenCalledWith(id, { original: 'original', markdown: '  *mine*\r\n', plain: true });
  expect(writesMade(writes)).toEqual(['saveDescription']);
});

test('a failed description save offers Resume and Discard on the sheet', async () => {
  const { server, controller, id, writes, open } = await setup();
  server.gate.fail({ method: 'PUT' }, 400);
  await act(async () => byType('Description').onChange('draft'));
  await press('card-done');
  await act(async () => controller.flush());
  expect(server.card(id)!.description).toBe('original');
  await open();
  const recovery = byType('Description').recovery;
  expect(recovery).toMatchObject({ pending: false, markdown: 'draft' });
  // Resume puts the failed text into the draft; Done saves it.
  await act(async () => byType('Description').onChange(recovery.markdown));
  expect(byType('Description').recovery).toBeUndefined();
  writes.saveDescription.mockClear();
  await press('card-done');
  expect(writes.saveDescription).toHaveBeenCalledWith(id, { original: 'original', markdown: 'draft', plain: true });
  await act(async () => controller.flush());
  expect(server.card(id)!.description).toBe('draft');
  expect(controller.descriptionDraft(id)).toBeUndefined();

  server.gate.fail({ method: 'PUT' }, 400);
  await open();
  await act(async () => byType('Description').onChange('second'));
  await press('card-done');
  await act(async () => controller.flush());
  await open();
  await act(async () => byType('Description').recovery.onDiscard());
  expect(controller.descriptionDraft(id)).toBeUndefined();
  expect(byType('Description').recovery).toBeUndefined();
});

test('while a description save is pending the description cannot be edited', async () => {
  const { server, controller, id, open } = await setup();
  server.gate.hold({ method: 'PUT' });
  await act(async () => byType('Description').onChange(''));
  await press('card-done');
  await open();
  expect(byType('Description').recovery).toMatchObject({ pending: true });
  server.gate.fail({ method: 'PUT' }, 400);
  server.gate.release();
  await act(async () => controller.flush());
  // The rejected text is not shown as if it were saved: the field goes back to the server text.
  const field = byType('Description');
  expect(field.recovery).toMatchObject({ pending: false, markdown: '' });
  expect(field.draft).toBe('original');
  expect(controller.card(id)!.description).toBe('original');
});

test.each(['archive', 'delete'] as const)('%s acts after its alert and closes without applying the draft', async (action) => {
  const { server, controller, id, writes, onClose } = await setup();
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
  await act(async () => controller.flush());
  expect(writesMade(writes)).toEqual([action === 'archive' ? 'archiveCard' : 'deleteCard']);
  expect(server.calls.filter((call) => call.startsWith('PUT'))).toEqual(
    action === 'archive' ? [expect.stringContaining('/archive')] : []);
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
  const { server, controller, id, onClose } = await setup();
  await act(async () => controller.deleteCard(id));
  await act(async () => controller.flush());
  expect(server.card(id)!.deletedAt).toBeGreaterThan(0);
  expect(byId('card-done').modifiers).toContainEqual({ name: 'disabled', args: [true] });
  await press('card-close');
  expect(sheet().isPresented).toBe(false);
  await act(async () => sheet().onDismiss());
  expect(onClose).toHaveBeenCalled();
});

test('a card that is gone offers its queued comment edits for Copy too', async () => {
  const { server, controller, id } = await setup();
  const comment = server.addComment(id, { message: 'original' });
  await act(async () => { await controller.listComments(id); });
  // The edit is on its way while the card is deleted elsewhere.
  server.gate.hold({ method: 'PUT' });
  await act(async () => { await controller.writeComment(id, { kind: 'edit', id: comment, base: 'original', message: 'edited' }); });
  await new MemoryDeckStore(server).deleteCard({ boardId: controller.boardId, stackId: server.card(id)!.stackId, cardId: id });
  await act(async () => controller.refresh());
  expect(byId('card-close')).toBeDefined();
  await press('copy-queued-comment-c' + comment);
  expect(jest.requireMock('../../../platform/clipboard').copyText).toHaveBeenCalledWith('edited');
  server.gate.release();
  await act(async () => controller.flush());
});

test('no card id renders nothing', async () => {
  const { controller } = await setup();
  await act(async () => view.render(<CardDetailsSheet controller={controller} cardId={null} onClose={jest.fn()} />));
  expect(sheet()).toBeUndefined();
});

describe('labels that differ only in case', () => {
  const variants = [{ id: 501, title: 'Bug', color: 'FF0000' }, { id: 502, title: 'bug', color: '00FF00' },
    { id: 503, title: 'X', color: '0000FF' }];
  const applied = () => byType('Tags').applied;

  test('Done with no change writes nothing', async () => {
    const { writes } = await setup({ labels: variants, labelIds: [501, 502] });
    expect(applied()).toEqual(['Bug', 'bug']);
    await act(async () => byType('Tags').onChange(['Bug', 'bug']));
    expect(dismissDisabled()).toBe(false);
    await press('card-done');
    expect(writesMade(writes)).toEqual([]);
  });

  test('with both applied, adding X only assigns X', async () => {
    const { id, writes } = await setup({ labels: variants, labelIds: [501, 502] });
    await act(async () => byType('Tags').onChange(['Bug', 'bug', 'X']));
    expect(applied()).toEqual(['Bug', 'bug', 'X']);
    await press('card-done');
    expect(writesMade(writes)).toEqual(['assignLabel']);
    expect(writes.assignLabel).toHaveBeenCalledWith(id, 503);
  });

  test('with only "bug" applied, another change keeps it', async () => {
    const { id, writes } = await setup({ labels: variants, labelIds: [502] });
    expect(applied()).toEqual(['bug']);
    await act(async () => byType('Tags').onChange(['bug', 'X']));
    expect(applied()).toEqual(['bug', 'X']);
    await press('card-done');
    expect(writesMade(writes)).toEqual(['assignLabel']);
    expect(writes.assignLabel).toHaveBeenCalledWith(id, 503);
  });

  test('removing the "Bug" pill removes that label, and "bug" can be picked beside "Bug"', async () => {
    const { id, writes } = await setup({ labels: variants, labelIds: [501, 502] });
    await act(async () => byType('Tags').onChange(['bug']));
    await press('card-done');
    expect(writesMade(writes)).toEqual(['unassignLabel']);
    expect(writes.unassignLabel).toHaveBeenCalledWith(id, 501);
    await act(async () => view.unmount());

    const second = await setup({ labels: variants, labelIds: [501] });
    expect(byType('Tags').options('')).toEqual(['bug', 'X']);
    await act(async () => byType('Tags').onChange(['Bug', 'bug']));
    await press('card-done');
    expect(writesMade(second.writes)).toEqual(['assignLabel']);
    expect(second.writes.assignLabel).toHaveBeenCalledWith(second.id, 502);
  });
});

test('recently used labels come first, and Done records the labels newly applied', async () => {
  const meta = new LocalMeta(new MemoryKeyValueStore());
  await meta.noteTagsUsed(['a task tag']);
  await meta.noteLabelsUsed(['Bug', 'Elsewhere']);
  const labels = [...LABELS, { title: 'Docs', color: '00AA00' }];
  const { controller } = await setup({ meta, labels });
  const [review, , docs] = controller.getSnapshot().board.labels;
  expect(byType('Tags').options('')).toEqual(['Bug', 'Docs', 'To review']);
  await act(async () => byType('Tags').onChange(['Docs', 'To review']));
  await press('card-done');
  await act(async () => {});
  expect(await meta.getRecentLabels()).toEqual(['To review', 'Docs', 'Elsewhere', 'Bug']);
  expect(await meta.getRecentTags()).toEqual(['a task tag']);
  expect([review.title, docs.title]).toEqual(['To review', 'Docs']);
});
