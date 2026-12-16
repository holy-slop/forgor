import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { AccountStore } from '../../data/accountStore';
import type { ListCollections, TaskListInfo } from '../../data/caldav';
import type { DeckApi, DeckBoard } from '../../data/deck';
import { errorText } from '../../data/errorText';
import type { LocalMeta, SmartListDefinition } from '../../data/local';
import { buildHome, moveRows, replaceGroup, type Group } from './home';

export interface HomeServices {
  store: AccountStore;
  lists: ListCollections;
  deck: DeckApi;
  meta: LocalMeta;
  registerList?: (url: string) => void;
}

export type Editor =
  | { kind: 'List'; item?: TaskListInfo }
  | { kind: 'Group'; item?: Group }
  | { kind: 'Board'; item?: DeckBoard };

export interface Draft {
  name: string;
  color: string;
  icon: string;
  listUrls: string[];
}

export function useHome(services: HomeServices, setBoards: (boards: DeckBoard[]) => void, active: boolean) {
  const { store, lists, deck, meta, registerList } = services;
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [groups, setGroups] = useState<Group[]>([]);
  const [smart, setSmart] = useState<SmartListDefinition[]>([]);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [now, setNow] = useState(() => new Date());
  const locked = useRef(false);

  const reload = useCallback(async (full: boolean) => {
    const results = await Promise.allSettled([
      store.refresh({ full }),
      deck.listBoards().then(setBoards),
      Promise.all([meta.getGroups(), meta.getSmartLists()]).then(([localGroups, definitions]) => {
        setGroups(localGroups);
        setSmart(definitions);
        setReady(true);
      }),
    ]);
    if (results[2].status === 'rejected') setReady(false);
    const failure = results.find(r => r.status === 'rejected');
    setNow(new Date());
    if (failure) setError(errorText(failure.reason));
  }, [store, deck, meta, setBoards]);

  const run = useCallback(async (write?: () => Promise<void>, full = false) => {
    if (locked.current || (write && store.getSnapshot().moving)) return false;
    locked.current = true;
    setBusy(true);
    setError('');
    let success = false;
    try {
      if (write) await write();
      else await store.flush();
      success = true;
    } catch (e) {
      setError(errorText(e));
    } finally {
      // A server write may have succeeded even if its readback failed.
      await reload(full);
      locked.current = false;
      setBusy(false);
    }
    return success;
  }, [reload, store]);

  const refresh = useCallback(async () => { await run(undefined, true); }, [run]);
  useEffect(() => {
    if (!active) return;
    // On return, let the account store skip calendars with unchanged ctags.
    void Promise.resolve().then(() => run());
    const timer = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(timer);
  }, [active, run]);

  const { lists: calendars, tasks, dueItems } = snapshot;
  const home = useMemo(() => buildHome({ lists: calendars, tasks, dueItems }, groups, smart, now),
    [calendars, tasks, dueItems, groups, smart, now]);

  function save(editor: Editor, draft: Draft) {
    return run(async () => {
      const { name, icon, color, listUrls } = draft;
      switch (editor.kind) {
        case 'Group': {
          const group = { ...(editor.item ?? { id: Date.now().toString(36) }), name, listUrls };
          await meta.setGroups(replaceGroup(groups, group));
          break;
        }
        case 'List': {
          const input = { displayName: name, icon, color };
          if (editor.item) await lists.updateList(editor.item.url, input);
          else {
            const created = await lists.createList(input);
            registerList?.(created.url);
          }
          break;
        }
        case 'Board': {
          const input = { title: name, color };
          if (editor.item) await deck.updateBoard(editor.item.id, input);
          else await deck.createBoard(input);
        }
      }
    });
  }

  function remove(editor: Editor) {
    return run(async () => {
      if (editor.kind === 'Group' && editor.item) {
        await meta.setGroups(replaceGroup(groups, editor.item, true));
      } else if (editor.kind === 'List' && editor.item) {
        const { url } = editor.item;
        await lists.deleteList(url);
        await Promise.all([meta.forgetList(url), meta.setGroups(groups.map(g => ({
          ...g, listUrls: g.listUrls.filter(u => u !== url),
        })))]);
      }
    });
  }

  function move([source]: number[], destination: number) {
    const change = moveRows(home.rows, source, destination);
    if (!change) return;
    if (change.orders.some(p => calendars.find(l => l.url === p.url)?.readOnly)) {
      setError('This move would change a read-only list.');
      return;
    }
    void run(async () => {
      for (const { url, order } of change.orders) await lists.updateList(url, { order });
      await meta.setGroups(change.groups);
    });
  }

  return { home, snapshot, busy, blocked: !ready || busy || snapshot.moving, error, setError, refresh, save, remove, move };
}
