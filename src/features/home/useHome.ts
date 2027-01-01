import { useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { errorText } from '../../data/errorText';
import type { LocalMeta, SmartListDefinition } from '../../data/local';
import { selectDueCards } from '../../data/store/selectors';
import type { Board, TaskList } from '../../model';
import { useQuery } from '../../ui/useQuery';
import { buildHome, moveRows, placeGroups, replaceGroup, type Group } from './home';
import { sameColor } from '../../model/color';
import { ListDeletionContext } from './listDeletion';
import { resolveIcons, saveList } from './operations';
import { editTagEverywhere } from './tagEdit';
import type { AccountSource, BoardsSource } from '../sources';

export interface HomeServices {
  /** The lists and reminders, read and changed on the device. */
  account: AccountSource;
  meta: LocalMeta;
  /** Pull to refresh runs it (a sync pass); without it, pull does nothing. */
  sync?: { run(): Promise<void> };
  /** The boards on the device (Home reads them with `useQuery(selectBoards)`). */
  boards: BoardsSource;
}

export type Editor =
  | { kind: 'List'; item?: TaskList }
  | { kind: 'Group'; item?: Group }
  | { kind: 'Board'; item?: Board };

export interface Draft {
  name: string;
  color: string;
  icon: string;
  listIds: string[];
  /** What the settings sheet opened with (an existing item): only differences are written. */
  initial?: { name: string; color: string; icon: string };
  /** A new list or board: the Location chosen for it, null for the device. Absent: none was chosen. */
  location?: string | null;
}

const READ_ONLY_MOVE = 'This move would change a read-only list.';

/**
 * Home's data and changes. Lists and reminders come from `services.account`, dated cards from the
 * store (`selectDueCards`); both change on the device at once. Groups, smart lists and icons are
 * device metadata: shown at once from what the workspace loaded at launch, and read again when
 * Home becomes active.
 */
export function useHome(services: HomeServices, active: boolean) {
  const { account, meta, boards, sync } = services;
  const lists = useSyncExternalStore(account.subscribe, account.lists);
  const tasks = useSyncExternalStore(account.subscribe, account.tasks);
  const dueItems = useQuery(selectDueCards);
  const [groups, setGroups] = useState<Group[]>(() => meta.groups<Group>() ?? []);
  const [smart, setSmart] = useState<SmartListDefinition[]>(() => meta.smartLists() ?? []);
  const [now, setNow] = useState(() => new Date());
  const [icons, setIcons] = useState(() => new Map(lists.flatMap((l) => {
    const icon = meta.icon(l.id);
    return icon ? [[l.id, icon] as const] : [];
  })));

  const reload = useCallback(async () => {
    const [stored, definitions] = await Promise.all([meta.getGroups(), meta.getSmartLists()]);
    setGroups(stored);
    setSmart(definitions);
    setNow(new Date());
  }, [meta]);

  useEffect(() => {
    if (!active) return;
    Promise.resolve().then(reload).catch(() => {});
    const timer = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(timer);
  }, [active, reload]);

  // A list's icon kept on the device (a server that refused the property).
  useEffect(() => {
    let current = true;
    resolveIcons(meta, lists).then(
      (resolved) => { if (current) setIcons(new Map(resolved.map(l => [l.id, l.icon]))); },
      () => {},
    );
    return () => { current = false; };
  }, [meta, lists]);

  /** Pull to refresh: a sync pass when there is one, then the device metadata again. */
  const refresh = useCallback(async () => {
    try {
      await sync?.run();
    } catch {
      // A sync pass's trouble is not Home's to show.
    }
    await reload().catch(() => {});
  }, [sync, reload]);

  const calendars = useMemo(() => lists.map(l => ({
    ...l, icon: l.icon || icons.get(l.id) || 'list.bullet',
  })), [lists, icons]);
  const home = useMemo(() => buildHome({ lists: calendars, tasks, dueItems }, groups, smart, now),
    [calendars, tasks, dueItems, groups, smart, now]);
  const { rows } = home;
  const latestRows = useRef(rows);
  useEffect(() => { latestRows.current = rows; });
  const groupsIn = (shown: typeof rows) => shown.flatMap(r => r.kind === 'group' ? [r.group] : []);
  const shownGroups = () => groupsIn(rows);

  /** Shows the groups at once, then stores them. */
  async function storeGroups(next: Group[]) {
    setGroups(next);
    await meta.setGroups(next);
  }

  /** Saves a settings sheet; resolves with the failure to show, if any. */
  async function save(editor: Editor, draft: Draft): Promise<string | undefined> {
    const { name, icon, color, listIds, initial, location } = draft;
    try {
      switch (editor.kind) {
        case 'Group': {
          const group = { ...(editor.item ?? { id: Date.now().toString(36) }), name, listIds };
          await storeGroups(placeGroups(rows, replaceGroup(shownGroups(), group)));
          break;
        }
        case 'List':
          saveList(account, { name, icon, color, initial, location }, editor.item?.id);
          break;
        case 'Board': {
          if (!editor.item) boards.create({ title: name, color, location });
          else {
            // Only what changed against what the sheet opened with (byte-for-byte rule).
            const patch = {
              ...(!initial || initial.name !== name ? { title: name } : {}),
              ...(!initial || !sameColor(initial.color, color) ? { color } : {}),
            };
            if (!Object.keys(patch).length) break;
            if (!editor.item.canManage) return 'This board is read-only.';
            boards.session(editor.item.id).updateBoard(patch);
          }
        }
      }
    } catch (e) {
      return errorText(e);
    }
  }

  async function removeList(listId: string): Promise<string | undefined> {
    const item = calendars.find(l => l.id === listId);
    if (!item) return undefined;
    if (item.readOnly) return 'This list is read-only.';
    try {
      const refused = await account.deleteList(listId);
      if (refused) return refused;
    } catch (e) {
      return errorText(e) || 'Could not delete the list. Try again.';
    }
    // Deleting the list took it out of its group; the positions are Home's. The groups keep their places
    // among the lists that stay, as Home shows them now: the check before the delete can take seconds.
    const now = latestRows.current;
    const positions = new Map(placeGroups(now, groupsIn(now), listId).map(g => [g.id, g.position]));
    // The list is gone by now, so a device that can't store or read its groups is no failure to delete it.
    const stored = await meta.updateGroups<Group>(gs => gs.map(g => positions.has(g.id) ? { ...g, position: positions.get(g.id) } : g))
      .catch(() => meta.getGroups()).catch(() => undefined);
    if (stored) setGroups(stored);
    return undefined;
  }

  /** Deletes a group (its lists stay) or a list; resolves with the failure to show, if any. */
  async function remove(editor: Editor): Promise<string | undefined> {
    if (editor.kind === 'Group' && editor.item) {
      try {
        await storeGroups(placeGroups(rows, replaceGroup(shownGroups(), editor.item, true)));
      } catch (e) {
        return errorText(e);
      }
    } else if (editor.kind === 'List' && editor.item) {
      return removeList(editor.item.id);
    }
  }

  // List Settings inside a list deletes through the same path.
  const deletion = useContext(ListDeletionContext);
  useEffect(() => deletion?.register(removeList));

  /**
   * A drag in Edit mode: lists among their siblings, groups with their lists. Returns why nothing
   * moved when the drag would change a read-only list's order (not ours to change).
   */
  function move([source]: number[], destination: number): string | undefined {
    const change = moveRows(rows, source, destination);
    if (!change) return;
    if (change.orders.some(p => calendars.find(l => l.id === p.id)?.readOnly)) return READ_ONLY_MOVE;
    for (const { id, order } of change.orders) account.updateList(id, { order });
    void storeGroups(change.groups).catch(() => {});
  }

  /**
   * Renames (`to`) or deletes (`to === null`) a tag everywhere (`editTagEverywhere`): one local
   * transaction, so there is no failed edit to retry (saving it is the device store's, whose
   * trouble Sync Issues lists).
   */
  function editTag(from: string, to: string | null): Promise<void> {
    return editTagEverywhere(account, from, to);
  }

  return { home, rows, lists: calendars, tasks, refresh, reload, save, remove, move, editTag };
}
