import { act } from 'react';
import { createRoot } from 'test-renderer';

import type { DeckBoardController, DeckBoardSnapshot, DeckCard, DeckStack } from '../../../data/deck';
import { TaggedCards } from '../../smart/TaggedCards';
import { Cards, type Actions } from '../Cards';
import type { CardEntry } from '../CardEntry';

/** F1: a card waiting on a conflict (the board snapshot's `held`) shows the warning mark, on the board and in a tag view. */

jest.mock('@expo/ui/swift-ui', () => new Proxy({
  List: { ForEach: ({ data, children }: any) => data.map((item: unknown, index: number) => children({ item, index })) },
  SwipeActions: Object.assign(({ children }: any) => children, { Actions: 'Actions' }),
}, { get: (obj, key) => Reflect.get(obj, key) ?? key }));
jest.mock('../RowLeading', () => ({ LeadingControl: 'Leading' }));

const card = (id: number): DeckCard => ({
  id, title: 'Card ' + id, description: '', stackId: 1, order: id, duedate: null, done: null, archived: false,
  labels: [], commentsCount: 0, lastModified: 0, ownerUid: 'me',
});
const stack: DeckStack = { id: 1, title: 'To do', order: 0, cards: [card(11), card(12)] };
const entry = { rows: (s: DeckStack) => s.cards, active: undefined, editor: () => null } as unknown as CardEntry;

test('only the held card has the mark', async () => {
  const actions = { held: [12], layout: [{ id: 1, title: 'To do' }], accent: '#007AFF' } as unknown as Actions;
  const root = createRoot();
  await act(async () => root.render(<Cards stack={stack} actions={actions} entry={entry} />));
  const ids = root.container.queryAll((i) => typeof i.props.testID === 'string' && i.props.testID.startsWith('held-'))
    .map((i) => i.props.testID);
  expect(ids).toEqual(['held-card-12']);
  await act(async () => root.unmount());
});

test('a tag view’s card waiting on a conflict has the mark (the board snapshot’s held)', async () => {
  const board = { id: 3, title: 'Launch', color: '0082c9', archived: false, labels: [] };
  const snapshot = { board, stacks: [stack], held: [11] } as unknown as DeckBoardSnapshot;
  const cards = stack.cards.map((c) => ({ ...c, boardId: 3 }));
  const root = createRoot();
  await act(async () => root.render(<TaggedCards cards={cards} boards={[snapshot]} open={jest.fn()} onLead={jest.fn()}
    controllers={[{ boardId: 3 } as unknown as DeckBoardController]} />));
  const ids = root.container.queryAll((i) => typeof i.props.testID === 'string' && i.props.testID.startsWith('held-'))
    .map((i) => i.props.testID);
  expect(ids).toEqual(['held-card-11']);
  await act(async () => root.unmount());
});
