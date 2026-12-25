import { useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { TaskListInfo } from '../../data/caldav';
import {
  BoardsUnreadable, type BoardListController, type BoardControllerFor, type DeckApi, type DeckBoard, type PendingTagEdits,
} from '../../data/deck';
import type { DueItem } from '../../data/dueItems';
import { errorCategory, errorText } from '../../data/errorText';
import type { LocalMeta, SmartListDefinition } from '../../data/local';
import { buildHome, moveRows, placeGroups, replaceGroup, type Group } from './home';
import { sameColor } from '../../model/color';
import { ListDeletionContext } from './listDeletion';
import { resolveIcons, saveList } from './operations';
import { editTagEverywhere, tagFailureText } from './tagEdit';
import type { AccountSource } from '../sources';

/** The old account store's Deck cards with a due date, until Task 11 reads them from the store. */
export interface DueFeed {
  subscribe(listener: () => void): () => void;
  items(): readonly DueItem[];
  /** Reads the cards again (after a card action). */
  refresh(): Promise<void>;
}

export interface HomeServices {
  /** The lists and reminders, read and changed on the device. */
  account: AccountSource;
  meta: LocalMeta;
  /** Pull to refresh runs it (a sync pass); without it, pull does nothing. */
  sync?: { run(): Promise<void> };
  deck: DeckApi;
  /** The boards, cached, and boards created here (the account's and the demo's). */
  boards: BoardListController;
  /** Today's and Scheduled's Deck cards (none without it). */
  due?: DueFeed;
  /** Tag edits everywhere made without a board listing (the old account's); without it, tag edits skip boards. */
  tagEdits?: PendingTagEdits;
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

const idle = () => () => {};
const NO_DUE: readonly DueItem[] = [];
const noDue = () => NO_DUE;

/** What to say when a change failed (offline is silent: the change waits). */
function failureText(e: unknown) {
  if (e instanceof BoardsUnreadable) return e.message;
  return errorCategory(e) === 'offline' ? undefined : errorText(e);
}

/** Runs tag edits one after the other (each queues label ops behind the one before). */
function tagQueue() {
  let tail = Promise.resolve();
  return <T>(work: () => Promise<T>) => {
    const job = tail.then(work);
    tail = job.then(() => {}, () => {});
    return job;
  };
}

/**
 * Home's data and changes. Lists and reminders come from `services.account` and change on the
 * device at once; groups and smart lists are device metadata, read when Home becomes active.
 * `boardController`: the account's board controllers (stable): tag edits everywhere queue their
 * label ops there.
 */
export function useHome(services: HomeServices, active: boolean, boardController: BoardControllerFor) {
  const { account, deck, meta, boards, sync, due, tagEdits } = services;
  const lists = useSyncExternalStore(account.subscribe, account.lists);
  const tasks = useSyncExternalStore(account.subscribe, account.tasks);
  const dueItems = useSyncExternalStore(due?.subscribe ?? idle, due?.items ?? noDue);
  const [groups, setGroups] = useState<Group[]>([]);
  const [smart, setSmart] = useState<SmartListDefinition[]>([]);
  const [now, setNow] = useState(() => new Date());
  const [icons, setIcons] = useState(new Map<string, string>());
  // Tag edits queued or running.
  const [tagEditCount, setTagEditCount] = useState(0);
  const [queueTag] = useState(tagQueue);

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
      (resolved) => { if (current) setIcons(new Map(resolved.map(l => [l.url, l.icon]))); },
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
    ...l, icon: l.icon || icons.get(l.url) || 'list.bullet',
  })), [lists, icons]);
  const home = useMemo(() => buildHome({ lists: calendars, tasks, dueItems }, groups, smart, now),
    [calendars, tasks, dueItems, groups, smart, now]);
  const { rows } = home;
  const shownGroups = () => rows.flatMap(r => r.kind === 'group' ? [r.group] : []);

  /** Shows the groups at once, then stores them. */
  async function storeGroups(next: Group[]) {
    setGroups(next);
    await meta.setGroups(next);
  }

  /** Saves a settings sheet; resolves with the failure to show, if any. */
  async function save(editor: Editor, draft: Draft): Promise<string | undefined> {
    const { name, icon, color, listUrls, initial } = draft;
    try {
      switch (editor.kind) {
        case 'Group': {
          const group = { ...(editor.item ?? { id: Date.now().toString(36) }), name, listUrls };
          await storeGroups(placeGroups(rows, replaceGroup(shownGroups(), group)));
          break;
        }
        case 'List':
          saveList(account, { name, icon, color, initial }, editor.item?.url);
          break;
        case 'Board': {
          // Queued: it shows at once and is created now, or once online (boardList.ts).
          if (!editor.item) boards.create({ title: name, color });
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
    } catch (e) {
      return failureText(e);
    }
  }

  async function removeList(url: string): Promise<string | undefined> {
    const item = calendars.find(l => l.url === url);
    if (!item) return undefined;
    if (item.readOnly) return 'This list is read-only.';
    // The groups keep their places among the lists that stay.
    const positions = new Map(placeGroups(rows, shownGroups(), url).map(g => [g.id, g.position]));
    try {
      await account.deleteList(url);
    } catch (e) {
      return failureText(e) || 'Could not delete the list. Try again.';
    }
    // Deleting the list took it out of its group; the positions are Home's.
    const stored = await meta.updateGroups<Group>(gs => gs.map(g => positions.has(g.id) ? { ...g, position: positions.get(g.id) } : g))
      .catch(() => meta.getGroups());
    setGroups(stored);
    return undefined;
  }

  /** Deletes a group (its lists stay) or a list; resolves with the failure to show, if any. */
  async function remove(editor: Editor): Promise<string | undefined> {
    if (editor.kind === 'Group' && editor.item) {
      try {
        await storeGroups(placeGroups(rows, replaceGroup(shownGroups(), editor.item, true)));
      } catch (e) {
        return failureText(e);
      }
    } else if (editor.kind === 'List' && editor.item) {
      return removeList(editor.item.url);
    }
  }

  // List Settings inside a list deletes through the same path.
  const deletion = useContext(ListDeletionContext);
  useEffect(() => deletion?.register(removeList));

  /** A drag in Edit mode: lists among their siblings, groups with their lists. */
  function move([source]: number[], destination: number) {
    const change = moveRows(rows, source, destination);
    if (!change) return;
    // A read-only list's order is not ours to change.
    if (change.orders.some(p => calendars.find(l => l.url === p.url)?.readOnly)) return;
    for (const { url, order } of change.orders) account.updateList(url, { order });
    void storeGroups(change.groups).catch(() => {});
  }

  /**
   * Renames (`to`) or deletes (`to === null`) a tag everywhere (`editTagEverywhere`), one edit at a
   * time. Resolves with the failure to show ('' when every board was updated). `boards`: the boards
   * on screen, used if they cannot be read again.
   */
  function editTag(from: string, to: string | null, shown: readonly DeckBoard[]): Promise<string> {
    setTagEditCount(n => n + 1);
    return queueTag(async () => {
      try {
        const failed = await editTagEverywhere({ account, deck, tagEdits, boardController }, shown, from, to);
        // The board listing (My Tags, Board Settings) reads the new labels.
        if (tagEdits) await sync?.run().catch(() => {});
        return failed ? tagFailureText(failed) : '';
      } catch (e) {
        return failureText(e) ?? '';
      }
    }).finally(() => setTagEditCount(n => n - 1));
  }

  return { home, rows, lists: calendars, tasks, tagging: tagEditCount > 0, refresh, reload, save, remove, move, editTag };
}
