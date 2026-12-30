import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/** Time for the closing alert to animate away before the next one is presented. */
export const NEXT_NOTICE_DELAY_MS = 400;

export interface NoticeAlertProps {
  title: string;
  message: string | undefined;
  /** Identity of the event (default: the message). Passed back to `onDismiss`. */
  eventKey?: string;
  onDismiss: (eventKey: string) => void;
}

/** Which message a `NoticeAlert` presents. */
export function useNoticeAlert({ message, eventKey, onDismiss }: Omit<NoticeAlertProps, 'title'>) {
  const [closing, setClosing] = useState(false);
  // The presented event and its acknowledgment stay together until the alert closes, even if
  // the screen meanwhile names another event first.
  // Without `eventKey` the alert follows `message` live (callers that clear "the current" message).
  const [latched, setLatched] = useState<{ key: string; message: string }>();
  if (eventKey !== undefined && !closing && !latched && message !== undefined) setLatched({ key: eventKey, message });
  const active = eventKey !== undefined ? latched : message !== undefined ? { key: message, message } : undefined;
  const presented = !closing && active !== undefined;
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
    if (!open.current || !active) return;
    open.current = false;
    setClosing(true);
    setLatched(undefined);
    onDismiss(active.key);
  };
  return { presented, message: active?.message ?? '', dismiss };
}
