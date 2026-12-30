import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { SmartListDefinition } from '../../data/local';
import { selectDueCards, type DueCard } from '../../data/store/selectors';
import { localDayOf, tagIndex, type Card } from '../../model';
import { DEFAULT_LIST_COLOR } from '../../ui/theme';
import { useQuery } from '../../ui/useQuery';
import type { BoardSession } from '../../data/store/boardSession';
import { runLeading, type LeadingAction } from '../deck/board';
import type { HomeServices } from '../home/useHome';
import type { DetailsTarget } from '../tasks/details/session';
import { DueCardUnavailable } from './card';
import { clearCompleted } from './clearCompleted';
import { defaultList } from './logic';
import { useResultDelete } from './Results';
import { sectionsFor, type Section } from './sections';
import { useSmartNotices } from './useSmartNotices';
import { useSmartRows } from './useSmartRows';
import { useTaggedCards, type TagDeck } from './useTaggedCards';

export interface SmartScreenProps {
  services: HomeServices;
  route: string;
  active: boolean;
  close: () => void;
  /** A dated card's circle (`done`) or row was tapped (`actOnCard`). */
  card: (item: DueCard, done: boolean) => void | Promise<void>;
  /** Deck access for a tag view, which also lists the cards carrying a label of that name. */
  deck?: TagDeck;
}

function actionGuard() {
  let pending = false;
  return {
    begin() {
      if (pending) return false;
      pending = true;
      return true;
    },
    end() {
      pending = false;
    },
  };
}

/** A smart result screen's data (Today, Scheduled, All, Completed, a tag or a custom smart list), what is open over it, and what its controls do. */
export function useSmartScreen({ services, route, active, close, card, deck }: SmartScreenProps) {
  const { account, meta, sync } = services;
  const lists = useSyncExternalStore(account.subscribe, account.lists);
  const tasks = useSyncExternalStore(account.subscribe, account.tasks);
  const dueItems = useQuery(selectDueCards);
  const [now, setNow] = useState(() => new Date());
  // A custom smart list's definition, at once when the workspace loaded it at launch.
  const [definition, setDefinition] = useState<SmartListDefinition | undefined>(() => route.startsWith('custom:')
    ? meta.smartLists()?.find((l) => l.id === route.slice(route.indexOf(':') + 1)) : undefined);
  const [inline, setInline] = useState(false);
  const [show, setShow] = useState(false);
  const [details, setDetails] = useState<DetailsTarget | null>(null);
  const [editor, setEditor] = useState(false);
  const [confirm, setConfirm] = useState<number | 'delete'>();
  // This screen's own messages; ids never repeat, so a stale acknowledgement clears nothing.
  const [local, setLocal] = useState<{ seq: number; queue: { id: number; message: string }[] }>({ seq: 0, queue: [] });
  const setError = useCallback((message: string) => {
    setLocal(({ seq, queue }) => ({ seq: seq + 1, queue: [...queue, { id: seq + 1, message }] }));
  }, []);
  const [tags, setTags] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [guard] = useState(actionGuard);
  const key = route.slice(route.indexOf(':') + 1);
  const tag = route.startsWith('tag:');
  const custom = route.startsWith('custom:');
  const all = route === 'smart:All';
  const completed = route === 'smart:Completed';
  const today = route === 'smart:Today';
  const scheduled = route === 'smart:Scheduled';
  const title =
    definition?.name ?? (custom ? 'Smart List' : tag ? [key, ...tags].map((t) => '#' + t).join(' ') : key);
  const listId = defaultList(lists);
  const accent =
    definition?.color ??
    (scheduled ? '#FF3B30' : completed ? '#8E8E93' : all ? '#48484A' : DEFAULT_LIST_COLOR);
  const notices = useSmartNotices(
    local.queue,
    (id) => setLocal((l) => ({ ...l, queue: l.queue.filter((e) => e.id !== id) })),
    account,
    lists,
    !!details,
  );
  const resultDelete = useResultDelete(account);
  const sections = (lingering?: ReadonlySet<string>) =>
    sectionsFor(route, { tasks, dueItems, lists }, now, show, definition?.filter, tags, lingering);
  const results = useSmartRows(account, all ? { tree: sections } : sections());
  const tagged = useTaggedCards(tag ? deck : undefined, [key, ...tags]);
  const locked = !!details || editor || busy || !active;
  useEffect(() => {
    if (!custom) return;
    let current = true;
    meta
      .getSmartLists()
      .then((lists) => {
        if (!current) return;
        const item = lists.find((l) => l.id === key);
        if (item) setDefinition(item);
        else close();
      })
      .catch(() => setError('Could not load this Smart List.'));
    return () => {
      current = false;
    };
  }, [custom, meta, key, close, setError]);
  useEffect(() => {
    if (!active) return;
    const tick = () => setNow(new Date());
    const immediate = setTimeout(tick, 0);
    const timer = setInterval(tick, 60000);
    return () => {
      clearTimeout(immediate);
      clearInterval(timer);
    };
  }, [active]);
  // Pull-to-refresh and More → Refresh: like the list screen, the sync pass when there is one
  // (its trouble is not this screen's to show).
  async function refresh() {
    if (!(await results.finish())) return;
    await sync?.run().catch(() => {});
    setNow(new Date());
  }
  async function run(action: () => Promise<void>) {
    if (locked || !guard.begin()) return;
    try {
      if (!(await results.finish())) return;
      setBusy(true);
      await action();
    } catch (error) {
      if (error instanceof DueCardUnavailable) {
        setError('This card was deleted or moved to another board.');
      } else {
        setError('Could not finish this action. Refresh and try again.');
      }
    } finally {
      guard.end();
      setBusy(false);
    }
  }
  async function remove() {
    const choice = confirm;
    setConfirm(undefined);
    if (choice === undefined) return;
    await run(async () => {
      if (choice === 'delete') {
        const lists = await meta.getSmartLists();
        await meta.setSmartLists(lists.filter((l) => l.id !== key));
        close();
        return;
      }
      clearCompleted(account, choice);
    });
  }
  function add(section: Section) {
    const target = section.listId ?? listId;
    if (!locked && target) results.add(target, section);
  }
  /** The view has a + button, but not while something is open over it. */
  const canAdd = !!listId && (today || scheduled || all);
  const showBubble = canAdd && !locked;
  /** The + button. */
  function addFirst() {
    const instant = new Date();
    setNow(instant);
    const day = localDayOf(instant);
    add(
      all
        ? { id: listId!, listId, items: [] }
        : today
          ? { id: 'allDay', day, title: 'All-Day', items: [] }
          : { id: day, day, title: 'Today', items: [] },
    );
  }
  return {
    title, accent, results, resultDelete, tagged, notices, setError, locked, busy, refresh, canAdd, showBubble, addFirst,
    details, setDetails, editor, setEditor, definition,
    confirm, setConfirm, remove, inline,
    /** Adding in a section: only in All and Scheduled. */
    add: (all || scheduled) && listId ? add : undefined,
    /** A dated card's circle or row was tapped. */
    actOnCard: (item: DueCard, done: boolean) => void run(async () => card(item, done)),
    /** A tagged card's circle was tapped. */
    lead: (session: BoardSession, item: Card, action: LeadingAction) => void run(async () => runLeading(session, item.id, action)),
    saved(next: SmartListDefinition) {
      setDefinition(next);
      setEditor(false);
    },
    menu: {
      locked, inline, show, tags, tagKey: key, kind: { tag, all, completed }, hasDefinition: !!definition,
      tagChoices: tagIndex(tasks).map((t) => t.tag),
      refresh: () => void refresh(),
      run, setInline, setShow, setTags, setConfirm,
      edit: () => setEditor(true),
    },
  };
}
