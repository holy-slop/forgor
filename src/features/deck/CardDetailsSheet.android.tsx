import type { LocalMeta } from '../../data/local';
import type { BoardSession } from '../../data/store/boardSession';
import { NotYetSheet } from '../../ui/components/NotYet';

/** Stands in until the card's details sheet has its Android view; the props are iOS's. */
export function CardDetailsSheet({ cardId, onClose }: {
  session: BoardSession;
  cardId: string | null;
  onClose(): void;
  meta?: LocalMeta;
}) {
  return <NotYetSheet title="Details" isPresented={cardId !== null} onClose={onClose} />;
}
