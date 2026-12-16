import { useEffect, useRef, useState } from 'react';
import type { LocalMeta, Section, ListPrefs } from '../../data/local';
import type { TaskListController } from '../../data/taskListController';

export function useListMeta(meta: LocalMeta, controller: TaskListController) {
  const url = controller.listUrl;
  const [sections, setSections] = useState<Section[]>([]);
  const [membership, setMembership] = useState<Record<string, string>>({});
  const [sort, setSort] = useState<ListPrefs['sort']>('manual');
  const [error, setError] = useState<string>();
  const [ready, setReady] = useState(false);
  const pending = useRef(Promise.resolve());
  const members = useRef<Record<string, string>>({});
  const enqueue = (write: () => Promise<void>) => {
    pending.current = pending.current
      .then(write)
      .catch(() => setError('Could not save list settings on this device.'));
  };
  useEffect(() => {
    let active = true;
    Promise.all([meta.getSections(url), meta.getMembership(url), meta.getListPrefs(url)])
      .then(([items, map, prefs]) => {
        if (!active) return;
        setSections(items);
        members.current = map;
        setMembership(map);
        if (prefs) {
          setSort(prefs.sort);
          controller.dispatch({ type: 'setShowCompleted', value: prefs.showCompleted });
        }
        setReady(true);
      })
      .catch(() => setError('Could not load list settings on this device.'));
    return () => {
      active = false;
    };
  }, [meta, url, controller]);
  function changeMembers(map: Record<string, string>) {
    members.current = map;
    setMembership(map);
    enqueue(() => meta.setMembership(url, map));
  }
  return {
    sections,
    membership,
    sort,
    error,
    setError,
    ready,
    async flush() {
      await pending.current;
    },
    async reload() {
      try {
        const map = await meta.getMembership(url);
        members.current = map;
        setMembership(map);
      } catch {
        setError('Could not load sections.');
      }
    },
    preferences(prefs: ListPrefs) {
      setSort(prefs.sort);
      controller.dispatch({ type: 'setShowCompleted', value: prefs.showCompleted });
      enqueue(() => meta.setListPrefs(url, prefs));
    },
    save(items: Section[]) {
      setSections(items);
      enqueue(() => meta.setSections(url, items));
      const ids = new Set(items.map((item) => item.id));
      changeMembers(Object.fromEntries(Object.entries(members.current).filter(([, id]) => ids.has(id))));
    },
    assign(uid: string, id?: string) {
      if (members.current[uid] === id) return;
      const map = { ...members.current };
      if (id) map[uid] = id;
      else delete map[uid];
      changeMembers(map);
    },
  };
}
