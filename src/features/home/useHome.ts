import { useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { AccountStore } from '../../data/accountStore';
import type { TaskListInfo } from '../../data/caldav';
import { BoardsUnreadable, type BoardListController, type BoardControllerFor, type DeckApi, type DeckBoard } from '../../data/deck';
import { errorCategory, errorText } from '../../data/errorText';
import type { LocalMeta, SmartListDefinition } from '../../data/local';
import type { SyncScheduler } from '../../data/sync/scheduler';
import { applyChange, applyMove, buildHome, moveRows, placeGroups, replaceGroup, type Group } from './home';
import { sameColor } from '../../model/color';
import { ListDeletionContext } from './listDeletion';
import { HomeQueue, ListRemoval, resolveIcons, saveList, writeGroups, type ListProgress } from './operations';
import { editTagEverywhere, tagFailureText } from './tagEdit';
import type { AccountSource } from '../sources';

export interface HomeServices {
  /** Lists themselves change through `store.collections`. */
  store: AccountStore;
  /** What the task screens and the details sheet read and move tasks through (Root's adapter over `store`). */
  account: AccountSource;
  deck: DeckApi;
  meta: LocalMeta;
  /** The boards, cached, and boards created here (the account's and the demo's). */
  boards: BoardListController;
  /** Every sync goes through it (data/sync/scheduler.ts): pull-to-refresh is a full pass. */
  sync: Pick<SyncScheduler, 'run'>;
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

const failureText = (e: unknown) => e instanceof StaleOrder || e instanceof BoardsUnreadable ? e.message : errorText(e);

/**
 * Home's data and writes. `boardController`: the account's board controllers (stable): tag edits
 * everywhere queue their label ops there. Reads go through the sync scheduler (`services.sync`),
 * which also plans again the tag edits made without a board listing.
 */
export function useHome(services: HomeServices, active: boolean, boardController: BoardControllerFor) {
  const { store, deck, meta, boards, sync } = services;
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

  // A sync pass (the lists, the boards with the tag edits planned over their listing, the due
  // items). `join`: a pass already running will do (returning to Home); otherwise the pass starts
  // after this call, so it reads after the writes just made.
  const reload = useCallback(async (full: boolean, join: boolean) => {
    const results = await Promise.allSettled([
      sync.run({ full, join }).then(async () => {
        const resolved = await resolveIcons(meta, store.getSnapshot().lists);
        setIcons(new Map(resolved.map(l => [l.url, l.icon])));
      }),
      Promise.all([meta.getGroups(), meta.getSmartLists()]).then(([localGroups, definitions]) => {
        setGroups(localGroups);
        setSmart(definitions);
        setReady(true);
      }),
    ]);
    if (results.some(r => r.status === 'rejected')) setReady(false);
    const failure = results.find(r => r.status === 'rejected');
    setNow(new Date());
    // Offline is silent (a state, not an error). The board listing's failure shows here.
    const boardsError = boards.getSnapshot().error;
    if (failure && errorCategory(failure.reason) !== 'offline') setError(errorText(failure.reason));
    else if (boardsError) setError(boardsError);
  }, [store, boards, meta, sync]);

  // `full`: the pass afterwards reads every list. Only returning to Home joins a pass already
  // running; a write's pass (and a pull's) starts after it, so it reads what the writes did.
  const run = useCallback((write?: () => Promise<void>, full = false, onFailure?: (e: unknown) => void) => queue.run(async () => {
    if (write && store.getSnapshot().moving) return false;
    setBusy(true);
    setError(moveFailure.current);
    let success = false;
    try {
      if (write) await store.homeWrite(write);
      else await removal.cleanup(meta);
      success = true;
    } catch (e) {
      onFailure?.(e);
      // Offline is silent: the change waits and syncs once back online.
      if (errorCategory(e) !== 'offline') setError(failureText(e));
    } finally {
      // A server write may have succeeded even if its readback failed.
      await reload(full, !write && !full);
      // An explicit refresh (pull, Retry) also resends writes the server refused, like the list
      // screen, after the pass read the lists; returning to Home leaves refusals for the user.
      if (!write && full) await store.flush({ retry: true });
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

  // List Settings inside a list deletes through the same path. Another list's removal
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
      moveFailure.current = errorCategory(e) === 'offline' ? '' : errorText(e);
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
        failure = errorCategory(e) === 'offline' ? '' : errorText(e);
      }
    }, true).then(() => failure, () => failure).finally(() => setTagEdits(n => n - 1));
  }

  const dismiss = useCallback((message: string) => {
    if (!message) moveFailure.current = '';
    setError(message);
  }, []);
  const blocked = !ready || snapshot.moving || !!pendingUrl;
  // Shown once the lists are (restored or read: the pass's lists step), not after the whole pass.
  const shown = loaded || (ready && snapshot.loadedOnce);
  return { home, rows, snapshot, calendars, busy, loaded: shown, blocked, pendingUrl, error, setError: dismiss,
    tagging: tagEdits > 0, refresh, save, remove, move, editTag };
}
