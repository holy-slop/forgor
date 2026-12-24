import { useSyncExternalStore } from 'react';

import type { DeckBoardController, RefusedOp } from '../../data/deck';
import { NoticeAlert } from '../../ui/components/NoticeAlert';
import { ErrorBanner } from '../../ui/components/States';

// Board and card can both be mounted. Observe the controller's single notice
// slot once, synchronously, so even changes batched into one render are captured.
function createQueue(controller: DeckBoardController) {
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
    const { notice, noticeId } = controller.getSnapshot();
    if (notice === undefined || noticeId === observedId) return;
    observedId = noticeId;
    append(notice, noticeId);
    emit();
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      stop ??= controller.subscribe(observe);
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
      if (event?.noticeId !== undefined) controller.clearNotice(event.noticeId);
      emit();
    },
  };
}

const queues = new WeakMap<DeckBoardController, ReturnType<typeof createQueue>>();

export function useDeckNotices(controller: DeckBoardController) {
  let queue = queues.get(controller);
  if (!queue) {
    queue = createQueue(controller);
    queues.set(controller, queue);
  }
  const event = useSyncExternalStore(queue.subscribe, queue.first);
  const alert = <NoticeAlert title="Deck" eventKey={event?.key} message={event?.message} onDismiss={queue.dismiss} />;
  return { alert, notify: queue.notify };
}

/**
 * Changes the server refused (decision 10, docs/conflicts.md), as the task list shows refused
 * writes: Retry sends the change again, Discard gives it up (it rolls back, with what needs it).
 */
export function RefusedBanners({ controller, refused, color }: {
  controller: DeckBoardController;
  refused: readonly RefusedOp[];
  color?: string;
}) {
  return (
    <>
      {refused.map(r => (
        <ErrorBanner key={r.opId} testID={'refused-' + r.opId} message={r.message} color={color}
          onRetry={() => controller.retryOp(r.opId)}
          action={{ label: 'Discard', accessibilityLabel: 'Discard unsaved change', onPress: () => controller.discardOp(r.opId) }} />
      ))}
    </>
  );
}
