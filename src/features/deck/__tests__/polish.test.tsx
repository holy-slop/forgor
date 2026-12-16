import { act } from 'react';
import { createRoot } from 'test-renderer';
import { DeckBoardController } from '../../../data/deck';
import { createDemoDeckStore } from '../../../data/demo/deckBoard';
import { Cards } from '../Cards';
import { CardLabels } from '../CardLabels';
import { shortPreview } from '../preview';

jest.mock('../../tasks/TaskRowControls', () => ({ CompletionCircle: 'Circle' }));
jest.mock('../CardEntry', () => ({}));
jest.mock('react-native', () => ({}));
jest.mock('@expo/ui/swift-ui/modifiers', () => new Proxy({}, {
  get: (_, key) => (value: unknown) => ({ [key]: value }),
}));
jest.mock('@expo/ui/swift-ui', () => new Proxy({
  List: Object.assign(({ children }: React.PropsWithChildren) => children, { ForEach: ({ data, children }: any) => children({ item: data[0] }) }),
  SwipeActions: Object.assign(({ children }: React.PropsWithChildren) => children, { Actions: 'Actions' }),
  useNativeState: (value: string) => ({ value }),
}, { get: (obj, key) => Reflect.get(obj, key) ?? key }));

async function setup() {
  const api = createDemoDeckStore();
  const controller = new DeckBoardController(api, (await api.listBoards())[0]);
  await controller.refresh();
  return controller;
}

test('fallback strips Markdown before shortening at a whole word', () => {
  const source = '*old*\n1. [pricing page](url)\n> next';
  expect(shortPreview(source, 18)).toBe('old pricing page…');
  expect(shortPreview(source, 30)).toBe('old pricing page next');
});

test.each([true, false])('board preview and spoken count with columns=%s', async columns => {
  const controller = await setup();
  const stack = controller.getSnapshot().stacks[0];
  const root = createRoot();
  const actions = { controller, accent: 'blue', open: jest.fn(), move: jest.fn(), refresh: jest.fn() };
  for (const commentsCount of [1, 2]) {
    const card = { ...stack.cards[0], description: '**Summary**', commentsCount, duedate: null };
    await act(async () => root.render(<Cards actions={actions} stack={{ ...stack, cards: [card] }}
      columns={columns} close={jest.fn()} />));
    const find = (key: string, value: string) => root.container.queryAll(i => i.props[key] === value)[0].props;
    expect(find('children', 'Summary').modifiers).toContainEqual({ lineLimit: 2 });
    expect(find('testID', 'open-card-' + card.id).modifiers).toContainEqual({
      accessibilityLabel: expect.stringContaining(commentsCount === 1 ? '1 comment,' : '2 comments,'),
    });
  }
  await act(async () => root.unmount());
});

test('Remove Label only unassigns and has no destructive role', async () => {
  const controller = await setup();
  const card = controller.getSnapshot().stacks.flatMap(s => s.cards).find(c => c.labels.length)!;
  const label = card.labels[0];
  const unassign = jest.spyOn(controller, 'unassignLabel').mockImplementation(jest.fn());
  const root = createRoot();
  await act(async () => root.render(<CardLabels controller={controller} id={card.id} />));
  const remove = root.container.queryAll(i => i.props.label === 'Remove Label')[0].props;
  expect(remove.role).toBeUndefined();
  remove.onPress();
  expect(unassign).toHaveBeenCalledWith(card.id, label.id);
  await act(async () => root.unmount());
});
