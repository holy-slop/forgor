import { Alert, Button, Text } from '@expo/ui/swift-ui';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/** Time for the closing alert to animate away before the next one is presented. */
export const NEXT_NOTICE_DELAY_MS = 400;

/**
 * An alert for a one-off message, shown while `message` is set; dismissing it calls `onDismiss`
 * once (which should clear that message). If another message follows, it is presented after the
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
  onDismiss,
}: {
  title: string;
  message: string | undefined;
  onDismiss: () => void;
}) {
  const [closing, setClosing] = useState(false);
  const presented = !closing && message !== undefined;
  const open = useRef(false);
  useLayoutEffect(() => {
    open.current = presented;
  }, [presented]);
  useEffect(() => {
    if (!closing) return;
    const timer = setTimeout(() => setClosing(false), NEXT_NOTICE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [closing]);
  const dismiss = () => {
    if (!open.current) return;
    open.current = false;
    setClosing(true);
    onDismiss();
  };
  return (
    <Alert
      title={title}
      isPresented={presented}
      onIsPresentedChange={(shown) => {
        if (!shown) dismiss();
      }}>
      <Alert.Trigger>
        <Text>{''}</Text>
      </Alert.Trigger>
      <Alert.Message>
        <Text>{message ?? ''}</Text>
      </Alert.Message>
      <Alert.Actions>
        <Button testID="notice-ok" label="OK" onPress={dismiss} />
      </Alert.Actions>
    </Alert>
  );
}
