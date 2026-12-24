/** One place that can hold a one-off notice (a screen's own queue, a list controller, the account store). */
export interface NoticeSource {
  /**
   * Identity of the source (event keys are `<key>:<id>`). Include whatever makes a replacement distinct (e.g. a controller's
   * instance id): a list that leaves and returns has a new controller whose notice ids start over.
   */
  key: string;
  notice?: { id: number; message: string };
  /** Clears the notice with this id (a stale id clears nothing). */
  acknowledge: (id: number) => void;
}

/** Props for `NoticeAlert`: the shown event, its identity and its acknowledgment. */
export interface NoticeQueue {
  message: string | undefined;
  /** Always set: an open alert keeps its event even when nothing is queued any more. */
  eventKey: string;
  onDismiss: (eventKey: string) => void;
}

const NONE = 'none';

/**
 * Picks the next one-off notice: the first source (in the order given: oldest first, so a
 * screen's own messages, then lists, then the account) that holds one. Each event carries
 * its source and id, so OK acknowledges only the event the open alert shows, even if another
 * arrives meanwhile. Spread the result into `NoticeAlert`.
 *
 * `paused` shows nothing (e.g. while a sheet is open) without clearing anything.
 */
export function useNoticeQueue(sources: readonly NoticeSource[], { paused = false }: { paused?: boolean } = {}): NoticeQueue {
  const current = paused ? undefined : sources.find((s) => s.notice);
  const onDismiss = (eventKey: string) => {
    if (eventKey === NONE) return;
    // `<source key>:<id>`; a source key may itself contain colons.
    const cut = eventKey.lastIndexOf(':');
    const key = eventKey.slice(0, cut);
    const id = Number(eventKey.slice(cut + 1));
    const source = sources.find((s) => s.key === key);
    // Only the source that raised the event, and only while it still holds that event.
    if (source?.notice?.id === id) source.acknowledge(id);
  };
  if (!current?.notice) return { message: undefined, eventKey: NONE, onDismiss };
  return { message: current.notice.message, eventKey: current.key + ':' + current.notice.id, onDismiss };
}
