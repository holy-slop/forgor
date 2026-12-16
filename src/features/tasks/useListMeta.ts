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
  const [attempt, retryLoad] = useState(0);
  const [saving, setSaving] = useState(false);
  const pending = useRef(Promise.resolve());
  const savingSections = useRef(false);
  const savedSections = useRef<Section[]>([]);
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
        savedSections.current = items;
        setSections(items);
        members.current = map;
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
    setError,
    ready,
    saving,
    retry() {
      setError(undefined);
      retryLoad((n) => n + 1);
    },
    async removeMoved(uids: string[]) {
      const map = { ...(await meta.getMembership(url)) };
      if (uids.some((uid) => Object.hasOwn(map, uid))) {
        for (const uid of uids) delete map[uid];
        await meta.setMembership(url, map);
      }
      members.current = map;
      setMembership(map);
    },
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
      if (savingSections.current) return;
      savingSections.current = true;
      setSaving(true);
      enqueue(async () => {
        try {
          const map = await meta.setSections(url, items);
          members.current = map;
          setMembership(map);
          savedSections.current = items;
          setSections(items);
        } finally {
          savingSections.current = false;
          setSaving(false);
        }
      });
    },
    assign(uid: string, id?: string) {
      // Return can create a sibling while a section deletion is pending.
      // Apply it to the committed snapshot, never to the pre-delete map.
      const apply = () => {
        if (members.current[uid] === id) return;
        if (id && !savedSections.current.some((s) => s.id === id)) return;
        const map = { ...members.current };
        if (id) map[uid] = id;
        else delete map[uid];
        members.current = map;
        setMembership(map);
        return map;
      };
      if (savingSections.current) {
        enqueue(async () => {
          const map = apply();
          if (map) await meta.setMembership(url, map);
        });
      } else {
        const map = apply();
        if (map) enqueue(() => meta.setMembership(url, map));
      }
    },
  };
}
