import { useEffect, useRef, useState } from 'react';
import type { LocalMeta, Section, ListPrefs } from '../../data/local';
import type { TaskListController } from '../../data/taskListController';

type Snapshot = { sections: Section[]; membership: Record<string, string> };
type Mutation = (state: Snapshot) => Snapshot;

export function useListMeta(meta: LocalMeta, controller: TaskListController) {
  const url = controller.listUrl;
  const [sections, setSections] = useState<Section[]>([]);
  const [membership, setMembership] = useState<Record<string, string>>({});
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
  const [saving, setSaving] = useState(false);
  const pending = useRef(Promise.resolve());
  const base = useRef<Snapshot>({ sections: [], membership: {} });
  const queued = useRef<Mutation[]>([]);
  const sectionWrites = useRef(0);
  const enqueue = (write: () => Promise<void>) => {
    const result = pending.current.then(write);
    pending.current = result.catch(() => notify('Could not save list settings on this device.'));
    return result;
  };
  // Replay outstanding edits over each acknowledgement so a slow write can
  // never move the active row back to an earlier group.
  const publish = () => {
    const next = queued.current.reduce((state, apply) => apply(state), base.current);
    setSections(next.sections);
    setMembership(next.membership);
  };
  const mutate = (apply: Mutation, changesSections = false) => {
    queued.current.push(apply);
    if (changesSections) {
      sectionWrites.current++;
      setSaving(true);
    }
    publish();
    return enqueue(async () => {
      try {
        const [sections, membership] = await Promise.all([meta.getSections(url), meta.getMembership(url)]);
        const next = apply({ sections, membership });
        if (changesSections) {
          next.membership = await meta.setSections(url, next.sections);
        } else if (next.membership !== membership) {
          await meta.setMembership(url, next.membership);
        }
        base.current = next;
      } finally {
        queued.current.shift();
        if (changesSections && --sectionWrites.current === 0) setSaving(false);
        publish();
      }
    });
  };
  useEffect(() => {
    let active = true;
    Promise.all([meta.getSections(url), meta.getMembership(url), meta.getListPrefs(url)])
      .then(([items, map, prefs]) => {
        if (!active) return;
        base.current = { sections: items, membership: map };
        setSections(items);
        setMembership(map);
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
    sections,
    membership,
    sort,
    error,
    notices,
    notify,
    dismissNotice(id: number) {
      setNotices((queue) => queue.filter((n) => n.id !== id));
    },
    ready,
    saving,
    retry() {
      setError(undefined);
      retryLoad((n) => n + 1);
    },
    removeMoved(uids: string[]) {
      return mutate((state) => {
        if (!uids.some((uid) => Object.hasOwn(state.membership, uid))) return state;
        const membership = { ...state.membership };
        for (const uid of uids) delete membership[uid];
        return { ...state, membership };
      });
    },
    async flush() {
      await pending.current;
    },
    reload() {
      return mutate((state) => state).catch(() => notify('Could not load sections.'));
    },
    preferences(prefs: ListPrefs) {
      setSort(prefs.sort);
      controller.dispatch({ type: 'setShowCompleted', value: prefs.showCompleted });
      enqueue(() => meta.setListPrefs(url, prefs));
    },
    save(update: (items: Section[]) => Section[]) {
      void mutate((state) => {
        const sections = update(state.sections);
        const ids = new Set(sections.map((section) => section.id));
        const membership = Object.fromEntries(
          Object.entries(state.membership).filter(([, id]) => ids.has(id)),
        );
        return { sections, membership };
      }, true);
    },
    assign(uid: string, id?: string) {
      void mutate((state) => {
        if (state.membership[uid] === id || (id && !state.sections.some((s) => s.id === id))) return state;
        const membership = { ...state.membership };
        if (id) membership[uid] = id;
        else delete membership[uid];
        return { ...state, membership };
      });
    },
  };
}
