import { useCallback, useState } from 'react';

import type { BoardSession } from '../../data/store/boardSession';

export type Removal = 'Archive' | 'Delete';

/** The question before a card is archived or deleted (`useCardRemoval` shows it). */
export function useRemoval(session: BoardSession, onRemoved?: (id: string, action: Removal) => void) {
  const [confirm, setConfirm] = useState<{ action: Removal; id: string; title: string }>();
  const ask = useCallback((id: string, action: Removal) => {
    setConfirm({ action, id, title: session.card(id)?.title ?? '' });
  }, [session]);
  return {
    ask,
    asking: !!confirm,
    verb: confirm?.action ?? 'Remove',
    title: confirm?.title ?? '',
    cancel: () => setConfirm(undefined),
    remove() {
      if (!confirm) return;
      if (confirm.action === 'Archive') session.archiveCard(confirm.id);
      else session.deleteCard(confirm.id);
      setConfirm(undefined);
      onRemoved?.(confirm.id, confirm.action);
    },
  };
}
