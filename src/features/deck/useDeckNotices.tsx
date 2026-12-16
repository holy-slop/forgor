import { useSyncExternalStore } from 'react';

import type { DeckBoardController } from '../../data/deck';
import { NoticeAlert } from '../../ui/components/NoticeAlert';

// Board and card can both be mounted. Observe the controller's single notice
// slot once, synchronously, so even changes batched into one render are captured.
function createQueue(controller: DeckBoardController) {
  type Event = { key: string; message: string };
  const pending: Event[] = [];
  const listeners = new Set<() => void>();
  let stop: (() => void) | undefined;
  let latest: Event | undefined;
  let sequence = 0;

  function emit() {
    listeners.forEach(listener => listener());
  }
  function append(message: string) {
    const event = { key: String(++sequence), message };
    pending.push(event);
    return event;
  }
  function observe() {
    const { notice } = controller.getSnapshot();
    if (notice === latest?.message) return;
    latest = notice === undefined ? undefined : append(notice);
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
      if (event === latest && controller.getSnapshot().notice === event?.message) controller.clearNotice();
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
