import { Alert, Button, Text } from '@expo/ui/swift-ui';
import { accessibilityLabel } from '@expo/ui/swift-ui/modifiers';
import { clearAgeLabel } from '../../ui/components/confirm';

/** Confirms deleting the Smart List ('delete') or clearing completed reminders (the months to keep). */
export function SmartConfirm({ choice, cancel, confirm }: {
  choice: number | 'delete' | undefined;
  cancel: () => void;
  confirm: () => void;
}) {
  const destructive = choice === 'delete' ? 'Delete Smart List' : 'Clear Completed';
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
        <Text>
          {choice === 'delete'
            ? 'Your reminders will stay in their lists.'
            : 'Permanently delete completed reminders in writable lists · ' + clearAgeLabel(Number(choice))}
        </Text>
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
