import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { AccountStore } from '../../data/accountStore';
import type { ListCollections, TaskListInfo } from '../../data/caldav';
import type { DeckApi, DeckBoard } from '../../data/deck';
import { runInSession } from '../../data/session';
import { errorText } from '../../data/errorText';
import type { LocalMeta, SmartListDefinition } from '../../data/local';
import { applyMove, buildHome, moveRows, placeGroups, replaceGroup, type Group } from './home';
import { HomeQueue, ListRemoval, resolveIcons, saveList, type ListProgress } from './operations';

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
  // True once the first load attempt has finished, successful or not.
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [now, setNow] = useState(() => new Date());
  const [queue] = useState(() => new HomeQueue());
  // The editor survives reloads and retries. A newly opened sheet has a fresh identity.
  const [listProgress] = useState(() => new WeakMap<Editor, ListProgress>());
  const [removal] = useState(() => new ListRemoval());
  const [pendingUrl, setPendingUrl] = useState<string>();
  // Order shown after a drop until the queued write and reload finish.
  const [optimistic, setOptimistic] = useState<ReturnType<typeof buildHome>['rows']>();
  const moves = useRef(0);
  const [icons, setIcons] = useState(new Map<string, string>());

  const reload = useCallback(async (full: boolean) => {
    const results = await Promise.allSettled([
      store.refresh({ full }).then(async () => {
        const resolved = await resolveIcons(meta, store.getSnapshot().lists);
        setIcons(new Map(resolved.map(l => [l.url, l.icon])));
      }),
      runInSession(deck.session, () => deck.listBoards()).then(setBoards),
      Promise.all([meta.getGroups(), meta.getSmartLists()]).then(([localGroups, definitions]) => {
        setGroups(localGroups);
        setSmart(definitions);
        setReady(true);
      }),
    ]);
    if (results[0].status === 'rejected' || results[2].status === 'rejected') setReady(false);
    const failure = results.find(r => r.status === 'rejected');
    setNow(new Date());
    if (failure) setError(errorText(failure.reason));
  }, [store, deck, meta, setBoards]);

  const run = useCallback((write?: () => Promise<void>, full = false) => queue.run(async () => {
    if (write && store.getSnapshot().moving) return false;
    setBusy(true);
    setError('');
    let success = false;
    try {
      if (write) await store.homeWrite(write);
      else {
        // An explicit refresh (pull, Retry) also resends writes the server refused, like the
        // list screen; returning to Home only flushes and leaves refusals for the user to decide.
        await store.flush({ retry: full });
        await removal.cleanup(meta);
      }
      success = true;
    } catch (e) {
      setError(errorText(e));
    } finally {
      // A server write may have succeeded even if its readback failed.
      await reload(full);
      setPendingUrl(removal.pendingUrl);
      setBusy(false);
      setLoaded(true);
    }
    return success;
  }, full), [queue, reload, store, removal, meta]);

  const refresh = useCallback(async () => { await run(undefined, true); }, [run]);
  useEffect(() => {
    if (!active) return;
    // On return, let the account store skip calendars with unchanged ctags.
    void Promise.resolve().then(() => run());
    const timer = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(timer);
  }, [active, run]);

  const { tasks, dueItems } = snapshot;
  const calendars = useMemo(() => snapshot.lists.map(l => ({
    ...l, icon: l.icon || icons.get(l.url) || 'list.bullet',
  })), [snapshot.lists, icons]);
  const home = useMemo(() => buildHome({ lists: calendars, tasks, dueItems }, groups, smart, now),
    [calendars, tasks, dueItems, groups, smart, now]);

  const rows = optimistic ?? home.rows;

  function save(editor: Editor, draft: Draft) {
    return run(async () => {
      const { name, icon, color, listUrls } = draft;
      switch (editor.kind) {
        case 'Group': {
          const group = { ...(editor.item ?? { id: Date.now().toString(36) }), name, listUrls };
          await meta.setGroups(placeGroups(home.rows, replaceGroup(groups, group)));
          break;
        }
        case 'List': {
          const progress = listProgress.get(editor) ?? {};
          listProgress.set(editor, progress);
          await saveList({ lists, meta, registerList }, { name, icon, color }, editor.item?.url, progress);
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
        await meta.setGroups(placeGroups(home.rows, replaceGroup(groups, editor.item, true)));
      } else if (editor.kind === 'List' && editor.item) {
        await removal.remove({ lists, meta }, editor.item.url, home.rows);
      }
    });
  }

  function move([source]: number[], destination: number) {
    const change = moveRows(rows, source, destination);
    if (!change) return;
    if (change.orders.some(p => calendars.find(l => l.url === p.url)?.readOnly)) {
      setError('This move would change a read-only list.');
      return;
    }
    // The queued closure survives renewal. Advance only after a confirmed update.
    let next = 0;
    setOptimistic(applyMove(rows, source, destination));
    moves.current++;
    void run(async () => {
      while (next < change.orders.length) {
        const { url, order } = change.orders[next];
        await lists.updateList(url, { order });
        next++;
      }
      await meta.setGroups(change.groups);
    }).finally(() => {
      // run() reloads before it settles, so the server order is current here, also after a failure.
      if (--moves.current === 0) setOptimistic(undefined);
    });
  }

  const blocked = !ready || snapshot.moving || !!pendingUrl;
  return { home, rows, snapshot, calendars, busy, loaded, blocked, pendingUrl, error, setError,
    refresh, save, remove, move };
}
