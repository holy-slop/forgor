import { Dialog } from './Dialog';
import { NEXT_NOTICE_DELAY_MS, useNoticeAlert, type NoticeAlertProps } from './useNoticeAlert';

export { NEXT_NOTICE_DELAY_MS };

/**
 * A dialog for a one-off message, shown while `message` is set; closing it calls `onDismiss` once with the
 * shown event's key (which should clear that event). If another message follows, it comes after a moment, so
 * that a second tap on OK can't close it unseen. Render it anywhere in the screen.
 */
export function NoticeAlert({ title, message, eventKey, onDismiss }: NoticeAlertProps) {
  const alert = useNoticeAlert({ message, eventKey, onDismiss });
  return (
    <Dialog isPresented={alert.presented} title={title} message={alert.message} onDismiss={alert.dismiss}
      confirm={{ label: 'OK', testID: 'notice-ok', onPress: alert.dismiss }} />
  );
}
