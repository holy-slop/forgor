import { useMemo } from 'react';

import type { BoardSession } from '../../data/store/boardSession';
import type { Card, Label } from '../../model';
import { formatDue } from '../../ui/dateFormat';
import { cardLabels } from './board';
import { shortPreview } from './preview';
import { useCommentCount } from './useCommentCount';

/** What VoiceOver and TalkBack say for a card's row. `labels` are the board's. */
export function useSpokenCard(card: Card, { session, labels }: { session: BoardSession; labels: readonly Label[] }): string {
  const comments = useCommentCount(session, card.id);
  const own = useMemo(() => cardLabels(card, labels), [card, labels]);
  const description = useMemo(() => shortPreview(card.description), [card.description]);
  return [card.title, ...own.map(label => label.title), card.due && 'Due ' + formatDue(card.due),
    comments > 0 && comments + (comments === 1 ? ' comment' : ' comments'), description].filter(Boolean).join(', ');
}
