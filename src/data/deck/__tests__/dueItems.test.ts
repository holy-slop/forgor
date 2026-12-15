import { createDemoDeckStore, DEMO_DECK } from '../../demo';
import type { DueItem } from '../../dueItems';
import { DeckDueItemsSource } from '../dueItems';
import type { DeckApi } from '../types';

type Upcoming = Awaited<ReturnType<DeckApi['listUpcomingCards']>>[number];

const card = (id: number, title: string, duedate: string, boardId = 1): Upcoming => ({
  id, title, duedate, boardId, boardTitle: `Board ${boardId}`, stackId: 10 + boardId, description: '', order: 0,
  done: null, archived: false, labels: [], commentsCount: 0, lastModified: 1, ownerUid: 'u',
});

describe('DeckDueItemsSource', () => {
  it('maps upcoming cards to due items sorted by due (a day before timed dues of that day), then title', async () => {
    const nineLocal = new Date(2026, 11, 16, 9).toISOString();
    const upcoming = [
      card(3, 'b timed', nineLocal),
      card(1, 'later', '2027-01-10'),
      card(2, 'a timed', nineLocal, 2),
      card(4, 'all day', '2026-12-16'),
      card(5, 'overdue', '2026-12-01T08:00:00.000Z'),
    ];
    const source = new DeckDueItemsSource({ listUpcomingCards: async () => upcoming });
    const items = await source.listDueItems();
    expect(items[0]).toEqual<DueItem>({
      kind: 'deckCard', boardId: 1, boardTitle: 'Board 1', cardId: 5, stackId: 11, title: 'overdue',
      due: '2026-12-01T08:00:00.000Z', done: null,
    });
    expect(items.map((i) => i.title)).toEqual(['overdue', 'all day', 'a timed', 'b timed', 'later']);
  });

  it('lists each card once', async () => {
    const dup = card(7, 'x', '2026-12-16');
    const source = new DeckDueItemsSource({ listUpcomingCards: async () => [dup, dup] });
    expect(await source.listDueItems()).toHaveLength(1);
  });

  it('works on the demo board', async () => {
    const now = new Date(2026, 11, 15, 12);
    const items = await new DeckDueItemsSource(createDemoDeckStore(now, () => now)).listDueItems();
    expect(items.map((i) => i.cardId)).toEqual([
      DEMO_DECK.cards.tshirts, DEMO_DECK.cards.announcement, DEMO_DECK.cards.pricing, DEMO_DECK.cards.roadmap,
    ]);
    expect(items.every((i) => i.kind === 'deckCard' && i.boardTitle === 'Launch Plan')).toBe(true);
  });
});
