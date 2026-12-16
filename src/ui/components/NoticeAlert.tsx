import { Alert, Button, Text } from '@expo/ui/swift-ui';

/**
 * An alert for a controller's notice or error, shown while `message` is set; dismissing it calls
 * `onDismiss` (which should clear the message).
 *
 * Anchor only: render it next to the screen's List (e.g. in a ZStack), never around it. A List
 * nested in an Alert loses the large title.
 */
export function NoticeAlert({
  title,
  message,
  onDismiss,
}: {
  title: string;
  message: string | undefined;
  onDismiss: () => void;
}) {
  return (
    <Alert
      title={title}
      isPresented={message !== undefined}
      onIsPresentedChange={(shown) => {
        if (!shown) onDismiss();
      }}>
      <Alert.Trigger>
        <Text>{''}</Text>
      </Alert.Trigger>
      <Alert.Message>
        <Text>{message ?? ''}</Text>
      </Alert.Message>
      <Alert.Actions>
        <Button testID="notice-ok" label="OK" onPress={onDismiss} />
      </Alert.Actions>
    </Alert>
  );
}
