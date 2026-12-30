import type { ReactNode } from 'react';

import type { BoardSession } from '../../data/store/boardSession';
import { NotYetPage } from '../../ui/components/NotYet';

/** Stands in until Board Settings has its Android view; the props are iOS's. */
export function BoardSettings({ onClose, alert }: {
  session: BoardSession;
  onClose(): void;
  deleteBoard?: () => void;
  start?: 'Add Column';
  alert?: ReactNode;
}) {
  return <NotYetPage title="Board Settings" onClose={onClose}>{alert}</NotYetPage>;
}
