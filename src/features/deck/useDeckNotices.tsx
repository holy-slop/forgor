import { useSyncExternalStore } from 'react';

import type { BoardSession } from '../../data/store/boardSession';
import { NoticeAlert } from '../../ui/components/NoticeAlert';

// Board and card can both be mounted. Observe the session's single notice
// slot once, synchronously, so even changes batched into one render are captured.
function createQueue(session: BoardSession) {
  type Event = { key: string; message: string; noticeId?: number };
  const pending: Event[] = [];
  const listeners = new Set<() => void>();
  let stop: (() => void) | undefined;
  let observedId: number | undefined;
  let sequence = 0;

  function emit() {
    listeners.forEach(listener => listener());
  }
  function append(message: string, noticeId?: number) {
    pending.push({ key: String(++sequence), message, noticeId });
  }
  function observe() {
    const { notice, noticeId } = session.getSnapshot();
    if (notice === undefined || noticeId === observedId) return;
    observedId = noticeId;
    append(notice, noticeId);
    emit();
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      stop ??= session.subscribe(observe);
      observe();
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          stop?.();
          stop = undefined;
        }
      };
    },
    first: () => pending[0],
    notify(message: string) {
      append(message);
      emit();
    },
    dismiss(key: string) {
      if (pending[0]?.key !== key) return;
      const event = pending.shift();
      if (event?.noticeId !== undefined) session.clearNotice(event.noticeId);
      emit();
    },
  };
}

const queues = new WeakMap<BoardSession, ReturnType<typeof createQueue>>();

/** The board's notices (the session's, e.g. "This board is read-only.", and the screen's own) as one alert queue. */
export function useDeckNotices(session: BoardSession) {
  let queue = queues.get(session);
  if (!queue) {
    queue = createQueue(session);
    queues.set(session, queue);
  }
  const event = useSyncExternalStore(queue.subscribe, queue.first);
  const alert = <NoticeAlert title="Board" eventKey={event?.key} message={event?.message} onDismiss={queue.dismiss} />;
  return { alert, notify: queue.notify };
}
