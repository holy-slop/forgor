import { Alert, Button, Text } from '@expo/ui/swift-ui';
import { accessibilityLabel } from '@expo/ui/swift-ui/modifiers';

import type { BoardSession } from '../../data/store/boardSession';
import { useRemoval, type Removal } from './useRemoval';

export type { Removal } from './useRemoval';

/**
 * Archive and Delete of a card, each after an alert naming the card: a List-view row's swipe
 * actions, and the card sheet's Archive Card and Delete Card rows. `onRemoved` runs right after a
 * confirmed removal (the sheet closes then, without applying its draft).
 */
export function useCardRemoval(session: BoardSession, onRemoved?: (id: string, action: Removal) => void) {
  const { ask, asking, verb, title, cancel, remove } = useRemoval(session, onRemoved);
  const alert = (
    <Alert title={verb + ' card?'} isPresented={asking}
      onIsPresentedChange={(shown) => { if (!shown) cancel(); }}>
      <Alert.Trigger><Text>{''}</Text></Alert.Trigger>
      <Alert.Message><Text>{title}</Text></Alert.Message>
      <Alert.Actions>
        <Button label="Cancel" testID="cancel-remove-card" role="cancel" modifiers={[accessibilityLabel('Cancel')]}
          onPress={cancel} />
        <Button label={verb} testID="confirm-remove-card" role="destructive"
          modifiers={[accessibilityLabel(verb + ' card')]}
          onPress={remove} />
      </Alert.Actions>
    </Alert>
  );
  /** `asking`: the alert is up (another alert of the same screen waits). */
  return { ask, alert, asking };
}
