import type { ReactNode } from 'react';

import type { BoardSession } from '../../data/store/boardSession';
import type { Card, Label } from '../../model';

export interface CardLabelsProps {
  /** Every label the ids may refer to (the board's). */
  labels: readonly Label[];
  /** The board's cards, to rank labels by use. */
  cards: readonly Pick<Card, 'labelIds'>[];
  /** The draft's label ids. */
  applied: readonly string[];
  /** The same as of the last event, when that is newer than what is drawn. */
  current?(): readonly string[];
  /** Recently used label titles, most recent first (`LocalMeta.getRecentLabels`). */
  recent: readonly string[];
  accent: string;
  onChange(ids: string[]): void;
  onCreate(name: string): void;
}

export interface NewLabelProps {
  name: string | undefined;
  session: BoardSession;
  onCreated(labelId: string): void;
  /** The page of this tag is done. */
  onClose(name: string): void;
  /** The page has fully gone. */
  onDismiss?(): void;
  /** The notice anchor, shown here while the page covers the details sheet. */
  alert: ReactNode;
}
