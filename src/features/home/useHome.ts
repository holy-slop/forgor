import { useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { AccountStore } from '../../data/accountStore';
import type { TaskListInfo } from '../../data/caldav';
import { BoardListController, type BoardControllerFor, type DeckApi, type DeckBoard } from '../../data/deck';
import { errorCategory, errorText } from '../../data/errorText';
import type { LocalMeta, SmartListDefinition } from '../../data/local';
import { applyChange, applyMove, buildHome, moveRows, placeGroups, replaceGroup, type Group } from './home';
import { sameColor } from '../../model/color';
import { ListDeletionContext } from './listDeletion';
import { HomeQueue, ListRemoval, resolveIcons, saveList, writeGroups, type ListProgress } from './operations';
import { editTagEverywhere, tagFailureText } from './tagEdit';

export interface HomeServices {
  /** Lists themselves change through `store.collections`. */
  store: AccountStore;
  deck: DeckApi;
  meta: LocalMeta;
  /** The boards, cached, and boards created here (the account's and the demo's). Absent (tests): `boardListOf` makes one. */
  boards?: BoardListController;
}

const ownBoardLists = new WeakMap<HomeServices, BoardListController>();

/** The services' board list; without one, one kept per services over their Deck client (memory only). */
export function boardListOf(services: HomeServices): BoardListController {
  if (services.boards) return services.boards;
  let own = ownBoardLists.get(services);
  if (!own) ownBoardLists.set(services, own = new BoardListController({ api: services.deck }));
  return own;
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
  /** What the settings sheet opened with (an existing item): only differences are written. */
  initial?: { name: string; color: string; icon: string };
}

/** A group edit was placed against queued moves, and one of them failed. */
class StaleOrder extends Error {
  constructor() {
    super('The order of your lists changed. Try again.');
  }
}

const failureText = (e: unknown) => e instanceof StaleOrder ? e.message : errorText(e);

/**
 * Home's data and writes. `boardController`: the account's board controllers (stable): tag edits
 * everywhere queue their label ops there, also those planned again after a board listing.
 */
export function useHome(services: HomeServices, active: boolean, boardController: BoardControllerFor) {
  const { store, deck, meta } = services;
  const boards = boardListOf(services);
  const { collections } = store;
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
  // A failed move bumps the epoch: moves queued behind it assumed it saved, so they are skipped.
  const epoch = useRef(0);
  // The failed move's message outlives the runs queued behind it until dismissed or the next move.
  const moveFailure = useRef('');
  const [icons, setIcons] = useState(new Map<string, string>());
  // Tag edits queued or running.
  const [tagEdits, setTagEdits] = useState(0);
  // The account store changed the stored groups (a list forgotten, e.g. its delete went out later,
  // or moved to the URL its create got): Home's copy follows.
  const { groupsRevision } = snapshot;
  useEffect(() => {
    if (!groupsRevision) return;
    let current = true;
    meta.getGroups().then(stored => { if (current) setGroups(stored); }, () => {});
    return () => { current = false; };
  }, [meta, groupsRevision]);

  // `fresh`: read after the writes just made, never joining a store refresh already reading.
  const reload = useCallback(async (full: boolean, fresh: boolean) => {
    const results = await Promise.allSettled([
      store.refresh({ full, fresh }).then(async () => {
        const resolved = await resolveIcons(meta, store.getSnapshot().lists);
        setIcons(new Map(resolved.map(l => [l.url, l.icon])));
      }),
      // The board list shows on its own (Root follows it); a full refresh also caches changed boards.
      boards.refresh({ full }).then((listing) => {
        // A live listing: tag edits made without one are planned again (their failures show on the boards).
        void store.tagEdits.replay(listing, boardController).catch(() => {});
      }),
      Promise.all([meta.getGroups(), meta.getSmartLists()]).then(([localGroups, definitions]) => {
        setGroups(localGroups);
        setSmart(definitions);
        setReady(true);
      }),
    ]);
    if (results[0].status === 'rejected' || results[2].status === 'rejected') setReady(false);
    const failure = results.find(r => r.status === 'rejected');
    setNow(new Date());
    // Offline is the status line's (a state, not an error).
    if (failure && errorCategory(failure.reason) !== 'offline') setError(errorText(failure.reason));
  }, [store, boards, meta, boardController]);

  // `full`: the reload afterwards reads every list. Only a plain refresh may join a full refresh
  // already queued; a write's reload must start after its own writes. A full write (a tag edit)
  // also asks the store for a fresh run, so it does not join a list screen's pull that read before
  // the writes landed.
  const run = useCallback((write?: () => Promise<void>, full = false, onFailure?: (e: unknown) => void) => queue.run(async () => {
    if (write && store.getSnapshot().moving) return false;
    setBusy(true);
    setError(moveFailure.current);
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
      onFailure?.(e);
      setError(failureText(e));
    } finally {
      // A server write may have succeeded even if its readback failed.
      await reload(full, full && !!write);
      setPendingUrl(removal.pendingUrl);
      setBusy(false);
      setLoaded(true);
    }
    return success;
  }, full && !write), [queue, reload, store, removal, meta]);

  const refresh = useCallback(async () => {
    moveFailure.current = '';
    await run(undefined, true);
  }, [run]);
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

  // Group edits and removals place groups against the order on screen, which includes queued
  // moves: the server rows would put moved groups back. They run behind those moves in the queue;
  // if one of them fails, the order they assumed is gone, so they ask to try again.
  function placement() {
    const mine = epoch.current;
    const current = rows;
    const shown = current.flatMap(r => r.kind === 'group' ? [r.group] : []);
    return {
      rows: current,
      groups: shown,
      check() {
        if (mine !== epoch.current) throw new StaleOrder();
      },
    };
  }

  function save(editor: Editor, draft: Draft) {
    const order = placement();
    return run(async () => {
      const { name, icon, color, listUrls, initial } = draft;
      switch (editor.kind) {
        case 'Group': {
          order.check();
          const group = { ...(editor.item ?? { id: Date.now().toString(36) }), name, listUrls };
          await writeGroups(meta, collections, placeGroups(order.rows, replaceGroup(order.groups, group)));
          break;
        }
        case 'List': {
          const progress = listProgress.get(editor) ?? {};
          listProgress.set(editor, progress);
          await saveList({ collections, meta }, { name, icon, color, initial }, editor.item?.url, progress);
          break;
        }
        case 'Board': {
          const input = { title: name, color };
          // Queued: it shows at once and is created now, or once online (boardList.ts).
          if (!editor.item) boards.create(input);
          else {
            // Only what changed against what the sheet opened with (byte-for-byte rule).
            const patch = {
              ...(!initial || initial.name !== name ? { title: name } : {}),
              ...(!initial || !sameColor(initial.color, color) ? { color } : {}),
            };
            if (Object.keys(patch).length) await deck.updateBoard(editor.item.id, patch);
          }
        }
      }
    });
  }

  function remove(editor: Editor, onFailure?: (e: unknown) => void) {
    const order = placement();
    return run(async () => {
      if (editor.kind === 'Group' && editor.item) {
        order.check();
        await writeGroups(meta, collections, placeGroups(order.rows, replaceGroup(order.groups, editor.item, true)));
      } else if (editor.kind === 'List' && editor.item) {
        // A retry after the list is gone only cleans up: it keeps the groups it computed first.
        if (!removal.pendingUrl) order.check();
        await removal.remove({ collections, meta }, editor.item.url, order.rows);
      }
    }, false, onFailure);
  }

  // List Settings inside a list deletes through the same path (spec 26). Another list's removal
  // still waiting for its local cleanup blocks it, as `blocked` does on Home.
  async function removeList(url: string) {
    const item = calendars.find(l => l.url === url);
    if (!item) return undefined;
    if (item.readOnly) return 'This list is read-only.';
    if (removal.pendingUrl && removal.pendingUrl !== url) return 'Another deleted list is still being cleaned up. Try again.';
    let failure = '';
    const ok = await remove({ kind: 'List', item }, e => { failure = failureText(e); });
    return ok ? undefined : failure || 'Could not delete the list. Try again.';
  }
  const deletion = useContext(ListDeletionContext);
  useEffect(() => deletion?.register(removeList));

  function move([source]: number[], destination: number) {
    const change = moveRows(rows, source, destination);
    if (!change) return;
    if (change.orders.some(p => calendars.find(l => l.url === p.url)?.readOnly)) {
      setError('This move would change a read-only list.');
      return;
    }
    moveFailure.current = '';
    setOptimistic(applyChange(applyMove(rows, source, destination), change));
    moves.current++;
    const mine = epoch.current;
    void run(async () => {
      if (mine === epoch.current) await write(change);
    }, false, e => {
      // Only a final failure gets here: homeWrite has already retried the closure after renewal.
      epoch.current++;
      moveFailure.current = errorText(e);
      setOptimistic(undefined);
    }).finally(() => {
      // run() reloads before it settles, so the server order is current here.
      if (--moves.current === 0) setOptimistic(undefined);
    });
    // The orders are queued locally (sent now, or once online); the closure may run again after
    // renewal, which queues the same orders again.
    async function write(pending: NonNullable<typeof change>) {
      for (const { url, order } of pending.orders) collections.update(url, { order });
      await collections.flush();
      const refused = pending.orders.map(({ url }) => collections.failure(url)).find(Boolean);
      if (refused) throw refused;
      await writeGroups(meta, collections, pending.groups);
    }
  }

  /**
   * Renames (`to`) or deletes (`to === null`) a tag everywhere (`editTagEverywhere`) as one queued
   * Home write: behind moves, settings saves, removals and other tag edits, never beside them. Home
   * reloads in full once its writes are done. Resolves with the failure to show ('' when every list
   * and board was updated). `boards`: the boards on screen, used if they cannot be read again.
   */
  function editTag(from: string, to: string | null, boards: readonly DeckBoard[]): Promise<string> {
    // Not run: a cross-list move started while it waited.
    let failure = 'Tags couldn’t be updated while reminders were moving. Try again.';
    setTagEdits(n => n + 1);
    return run(async () => {
      try {
        const failed = await editTagEverywhere({ store, deck, meta, boardController }, boards, from, to);
        failure = failed ? tagFailureText(failed) : '';
      } catch (e) {
        failure = errorText(e);
      }
    }, true).then(() => failure, () => failure).finally(() => setTagEdits(n => n - 1));
  }

  const dismiss = useCallback((message: string) => {
    if (!message) moveFailure.current = '';
    setError(message);
  }, []);
  const blocked = !ready || snapshot.moving || !!pendingUrl;
  return { home, rows, snapshot, calendars, busy, loaded, blocked, pendingUrl, error, setError: dismiss,
    tagging: tagEdits > 0, refresh, save, remove, move, editTag };
}
