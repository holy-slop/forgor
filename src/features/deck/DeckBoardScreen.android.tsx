import { useSyncExternalStore } from 'react';

import type { LocalMeta } from '../../data/local';
import type { BoardSession } from '../../data/store/boardSession';
import { NotYetScreen } from '../../ui/components/NotYet';

/** Stands in until the board screen has its Android view; the props are iOS's. */
export function DeckBoardScreen({ session }: {
  active: boolean;
  session: BoardSession;
  meta: LocalMeta;
  onOpen: (board: string, card: string) => void;
  sync?: () => Promise<void>;
  deleteBoard?: () => void;
}) {
  const { board } = useSyncExternalStore(session.subscribe, session.getSnapshot);
  return <NotYetScreen title={board.title} />;
}
