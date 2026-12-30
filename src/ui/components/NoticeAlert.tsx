import { Alert, Button, Text } from '@expo/ui/swift-ui';

import { NEXT_NOTICE_DELAY_MS, useNoticeAlert, type NoticeAlertProps } from './useNoticeAlert';

export { NEXT_NOTICE_DELAY_MS };

/**
 * An alert for a one-off message, shown while `message` is set; dismissing it calls `onDismiss`
 * once with the shown event's key (which should clear that event). If another message follows, it is presented after the
 * closing alert has gone: the native alert only re-presents when `isPresented` changes, and both
 * OK and the native dismissal report the same tap, so the second report must not dismiss the
 * next message unseen.
 *
 * Anchor only: render it next to the screen's List (e.g. in a ZStack), never around it. A List
 * nested in an Alert loses the large title.
 */
export function NoticeAlert({
  title,
  message,
  eventKey,
  onDismiss,
}: NoticeAlertProps) {
  const alert = useNoticeAlert({ message, eventKey, onDismiss });
  return (
    <Alert
      title={title}
      isPresented={alert.presented}
      onIsPresentedChange={(shown) => {
        if (!shown) alert.dismiss();
      }}>
      <Alert.Trigger>
        <Text>{''}</Text>
      </Alert.Trigger>
      <Alert.Message>
        <Text>{alert.message}</Text>
      </Alert.Message>
      <Alert.Actions>
        <Button testID="notice-ok" label="OK" onPress={alert.dismiss} />
      </Alert.Actions>
    </Alert>
  );
}
