import { useEffect, useRef, useState } from 'react';
import type { LocalMeta, ListPrefs } from '../../data/local';
import type { TaskListController } from '../../data/taskListController';

/** The list's on-device preferences (sort, Show Completed) and its one-off notices. */
export function useListMeta(meta: LocalMeta, controller: TaskListController) {
  const url = controller.listUrl;
  const [sort, setSort] = useState<ListPrefs['sort']>('manual');
  /** Blocks the screen until list settings load (Retry). */
  const [error, setError] = useState<string>();
  /** One-off messages, oldest first; each is acknowledged by id. */
  const [notices, setNotices] = useState<{ id: number; message: string }[]>([]);
  const noticeSeq = useRef(0);
  const notify = (message: string) => {
    const id = ++noticeSeq.current;
    setNotices((queue) => [...queue, { id, message }]);
  };
  const [ready, setReady] = useState(false);
  const [attempt, retryLoad] = useState(0);
  const pending = useRef(Promise.resolve());
  const enqueue = (write: () => Promise<void>) => {
    const result = pending.current.then(write);
    pending.current = result.catch(() => notify('Could not save list settings on this device.'));
    return result;
  };
  useEffect(() => {
    let active = true;
    meta
      .getListPrefs(url)
      .then((prefs) => {
        if (!active) return;
        if (prefs) {
          setSort(prefs.sort);
          controller.dispatch({ type: 'setShowCompleted', value: prefs.showCompleted });
        }
        setReady(true);
      })
      .catch(() => {
        if (active) setError('Could not load list settings on this device.');
      });
    return () => {
      active = false;
    };
  }, [meta, url, controller, attempt]);
  return {
    sort,
    error,
    notices,
    notify,
    dismissNotice(id: number) {
      setNotices((queue) => queue.filter((n) => n.id !== id));
    },
    ready,
    retry() {
      setError(undefined);
      retryLoad((n) => n + 1);
    },
    async flush() {
      await pending.current;
    },
    preferences(prefs: ListPrefs) {
      setSort(prefs.sort);
      controller.dispatch({ type: 'setShowCompleted', value: prefs.showCompleted });
      enqueue(() => meta.setListPrefs(url, prefs));
    },
  };
}
