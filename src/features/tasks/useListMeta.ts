import { useLayoutEffect, useRef, useState } from 'react';
import type { LocalMeta, ListPrefs } from '../../data/local';
import type { ListSource } from '../sources';

/**
 * The list's on-device preferences (sort, Show Completed) and its one-off notices. Preferences the
 * workspace loaded at launch apply before the first paint; otherwise the screen waits for the read.
 */
export function useListMeta(meta: LocalMeta, controller: ListSource) {
  const listId = controller.listId;
  const [sort, setSort] = useState<ListPrefs['sort']>(() => meta.listPrefs(listId)?.sort ?? 'manual');
  /** Blocks the screen until list settings load (Retry). */
  const [error, setError] = useState<string>();
  /** One-off messages, oldest first; each is acknowledged by id. */
  const [notices, setNotices] = useState<{ id: number; message: string }[]>([]);
  const noticeSeq = useRef(0);
  const notify = (message: string) => {
    const id = ++noticeSeq.current;
    setNotices((queue) => [...queue, { id, message }]);
  };
  const [ready, setReady] = useState(() => meta.listPrefs(listId) !== undefined);
  const [attempt, retryLoad] = useState(0);
  const pending = useRef(Promise.resolve());
  // One function for the screen's life: callbacks that wait for the writes keep their identity.
  const [flush] = useState(() => async () => {
    await pending.current;
  });
  const enqueue = (write: () => Promise<void>) => {
    const result = pending.current.then(write);
    pending.current = result.catch(() => notify('Could not save list settings on this device.'));
    return result;
  };
  // A layout effect: known preferences (Show Completed is the session's) apply before the first paint.
  useLayoutEffect(() => {
    let active = true;
    const apply = (prefs: ListPrefs | null) => {
      if (prefs) {
        setSort(prefs.sort);
        controller.dispatch({ type: 'setShowCompleted', value: prefs.showCompleted });
      }
      setReady(true);
    };
    const known = meta.listPrefs(listId);
    if (known !== undefined) {
      apply(known);
      return;
    }
    meta
      .getListPrefs(listId)
      .then((prefs) => {
        if (active) apply(prefs);
      })
      .catch(() => {
        if (active) setError('Could not load list settings on this device.');
      });
    return () => {
      active = false;
    };
  }, [meta, listId, controller, attempt]);
  return {
    sort,
    error,
    notices,
    dismissNotice(id: number) {
      setNotices((queue) => queue.filter((n) => n.id !== id));
    },
    ready,
    retry() {
      setError(undefined);
      retryLoad((n) => n + 1);
    },
    flush,
    preferences(prefs: ListPrefs) {
      setSort(prefs.sort);
      controller.dispatch({ type: 'setShowCompleted', value: prefs.showCompleted });
      enqueue(() => meta.setListPrefs(listId, prefs));
    },
  };
}
