import { Alert, Button, Text } from '@expo/ui/swift-ui';
import { accessibilityLabel } from '@expo/ui/swift-ui/modifiers';
import { useCallback, useState } from 'react';

import type { DeckBoardController } from '../../data/deck';

export type Removal = 'Archive' | 'Delete';

/**
 * Archive and Delete of a card, each after an alert naming the card: a List-view row's swipe
 * actions, and the card sheet's Archive Card and Delete Card rows. `onRemoved` runs right after a
 * confirmed removal (the sheet closes then, without applying its draft).
 */
export function useCardRemoval(controller: DeckBoardController, onRemoved?: (id: number, action: Removal) => void) {
  const [confirm, setConfirm] = useState<{ action: Removal; id: number; title: string }>();
  const ask = useCallback((id: number, action: Removal) => {
    setConfirm({ action, id, title: controller.card(id)?.title ?? '' });
  }, [controller]);
  const verb = confirm?.action ?? 'Remove';
  const alert = (
    <Alert title={verb + ' card?'} isPresented={!!confirm}
      onIsPresentedChange={(shown) => { if (!shown) setConfirm(undefined); }}>
      <Alert.Trigger><Text>{''}</Text></Alert.Trigger>
      <Alert.Message><Text>{confirm?.title ?? ''}</Text></Alert.Message>
      <Alert.Actions>
        <Button label="Cancel" testID="cancel-remove-card" role="cancel" modifiers={[accessibilityLabel('Cancel')]}
          onPress={() => setConfirm(undefined)} />
        <Button label={verb} testID="confirm-remove-card" role="destructive"
          modifiers={[accessibilityLabel(verb + ' card')]}
          onPress={() => {
            if (!confirm) return;
            if (confirm.action === 'Archive') controller.archiveCard(confirm.id);
            else controller.deleteCard(confirm.id);
            setConfirm(undefined);
            onRemoved?.(confirm.id, confirm.action);
          }} />
      </Alert.Actions>
    </Alert>
  );
  /** `asking`: the alert is up (another alert of the same screen waits). */
  return { ask, alert, asking: !!confirm };
}
