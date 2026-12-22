import { Alert, Button, Text } from '@expo/ui/swift-ui';
import { accessibilityLabel } from '@expo/ui/swift-ui/modifiers';
import { useCallback, useState } from 'react';

import type { DeckBoardController } from '../../data/deck';

export type Removal = 'Archive' | 'Delete';

/**
 * Archive and Delete of a card row (swipe, or the Columns ••• menu), each after an alert naming the
 * card. Moved here from the card sheet, which no longer offers them.
 */
export function useCardRemoval(controller: DeckBoardController) {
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
            if (confirm?.action === 'Archive') controller.archiveCard(confirm.id);
            else if (confirm) controller.deleteCard(confirm.id);
            setConfirm(undefined);
          }} />
      </Alert.Actions>
    </Alert>
  );
  return { ask, alert };
}
