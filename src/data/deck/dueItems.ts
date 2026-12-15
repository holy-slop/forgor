import { dueDate } from '../../model';
import type { DueItem, DueItemsSource } from '../dueItems';
import type { DeckApi } from './types';

/**
 * Deck cards with a due date for the Today and Scheduled smart lists: the open cards of every
 * active board (`listUpcomingCards`), sorted by due (a date without a time sorts at the start of
 * its day), then title. Which local day a due falls on is the smart list's business.
 */
export class DeckDueItemsSource implements DueItemsSource {
  constructor(private readonly deck: Pick<DeckApi, 'listUpcomingCards'>) {}

  async listDueItems(): Promise<DueItem[]> {
    const seen = new Set<number>();
    const items: DueItem[] = [];
    for (const card of await this.deck.listUpcomingCards()) {
      if (seen.has(card.id)) continue;
      seen.add(card.id);
      items.push({
        kind: 'deckCard',
        boardId: card.boardId,
        boardTitle: card.boardTitle,
        cardId: card.id,
        stackId: card.stackId,
        title: card.title,
        due: card.duedate,
        done: card.done,
      });
    }
    return items.sort(
      (a, b) => dueDate(a.due).getTime() - dueDate(b.due).getTime() || a.title.localeCompare(b.title) || a.cardId - b.cardId
    );
  }
}
