import type { BoardSession } from '../../data/store/boardSession';
import { Dialog } from '../../ui/components/Dialog';
import { useRemoval, type Removal } from './useRemoval';

export type { Removal } from './useRemoval';

/** Archive and Delete of a card, each after a question that names the card. `onRemoved` runs right after it. */
export function useCardRemoval(session: BoardSession, onRemoved?: (id: string, action: Removal) => void) {
  const { ask, asking, verb, title, cancel, remove } = useRemoval(session, onRemoved);
  const alert = (
    <Dialog isPresented={asking} title={verb + ' card?'} message={title} onDismiss={cancel}
      confirm={{ label: verb, accessibilityLabel: verb + ' card', role: 'destructive', testID: 'confirm-remove-card', onPress: remove }}
      cancel={{ label: 'Cancel', testID: 'cancel-remove-card', onPress: cancel }} />
  );
  return { ask, alert, asking };
}
