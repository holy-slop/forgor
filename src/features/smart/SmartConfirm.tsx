import { Alert, Button, Text } from '@expo/ui/swift-ui';
import { accessibilityLabel } from '@expo/ui/swift-ui/modifiers';
import { confirmWords, type SmartConfirmProps } from './smartProps';

/** Confirms deleting the Smart List ('delete') or clearing completed reminders (the months to keep). */
export function SmartConfirm({ choice, cancel, confirm }: SmartConfirmProps) {
  const { destructive, message } = confirmWords(choice);
  return (
    <Alert
      title={destructive + '?'}
      isPresented={choice !== undefined}
      onIsPresentedChange={(shown) => {
        if (!shown) cancel();
      }}
    >
      <Alert.Trigger>
        <Text>{''}</Text>
      </Alert.Trigger>
      <Alert.Message>
        <Text>{message}</Text>
      </Alert.Message>
      <Alert.Actions>
        <Button
          label="Cancel"
          role="cancel"
          testID="smart-cancel"
          modifiers={[accessibilityLabel('Cancel')]}
          onPress={cancel}
        />
        <Button
          label={destructive}
          role="destructive"
          testID="smart-confirm"
          modifiers={[accessibilityLabel(destructive)]}
          onPress={confirm}
        />
      </Alert.Actions>
    </Alert>
  );
}
