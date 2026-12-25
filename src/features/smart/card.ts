import type { DueCard } from '../../data/store/selectors';
import type { Workspace } from '../../data/workspace';

export class DueCardUnavailable extends Error {}

/**
 * A dated card's row in Today or Scheduled: its circle marks it done, a tap opens its details
 * sheet. A card no longer on an open board throws `DueCardUnavailable`.
 */
export function actOnCard(
  workspace: Pick<Workspace, 'existingBoardSession'>,
  item: Pick<DueCard, 'boardId' | 'cardId'>,
  done: boolean,
  /** Opens the card details sheet. */
  open: (boardId: string, cardId: string) => void,
) {
  // A deleted board gets no session of its own back (it would outlive the board).
  const session = workspace.existingBoardSession(item.boardId);
  if (!session || session.getSnapshot().removed || !session.card(item.cardId)) throw new DueCardUnavailable();
  if (done) session.setDone(item.cardId, true);
  else open(item.boardId, item.cardId);
}
