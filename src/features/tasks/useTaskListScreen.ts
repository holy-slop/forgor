import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { LocalMeta } from '../../data/local';
import type { VisibleRow } from '../../model';
import { useNoticeQueue } from '../../ui/components/useNoticeQueue';
import { listColor } from '../../ui/shownColor';
import type { Draft } from '../home/useHome';
import type { AccountSource, ListSource } from '../sources';
import type { DetailsTarget } from './details/session';
import { useListRows } from './list/useListRows';
import { useMoveBatch } from './list/useMoveBatch';
import { useBulkApply, useSelection } from './list/useSelection';
import { activePosition, type DraftPosition, type Sort } from './listLogic';
import type { Panel } from './panelProps';
import { useKeyboardHandoff } from './useKeyboardHandoff';
import { useLingeringCompletion } from './useLingeringCompletion';
import { useListMeta } from './useListMeta';
import { useRowActions } from './useRowActions';

export interface TaskListScreenProps {
  source: ListSource;
  account: AccountSource;
  meta: LocalMeta;
  /** Pull to refresh and More → Refresh: a sync pass, when there is one; otherwise they do nothing. */
  sync?: () => Promise<void>;
  /** List Settings' Save: the list's name, colour and icon. */
  saveList: (draft: Draft) => Promise<void>;
  /** Shown while the list is not (or no longer) among the account's lists. */
  title: string;
  color?: string;
  /** Delete List in List Settings: resolves with the message to show, or undefined once deleted. */
  deleteList?: () => Promise<string | undefined>;
  /** The list was deleted and its settings sheet has closed: leave the screen. */
  onDeleted?: () => void;
}

const keyExtractor = (row: VisibleRow) => row.uid;

/** A list screen's data, what is open over it, and what its controls do. */
export function useTaskListScreen({ source, account, meta, sync, title, color }: TaskListScreenProps) {
  const lists = useSyncExternalStore(account.subscribe, () => account.lists());
  const listId = source.listId;
  const found = lists.find((l) => l.id === listId);
  // A list that is gone keeps its name and colour.
  const [info, setInfo] = useState(found);
  if (found && found !== info) setInfo(found);
  const name = info?.name ?? title;
  const accent = listColor(info?.color || color);
  const snap = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const state = snap.ui;
  const { readOnly } = snap;
  const gone = !!snap.gone;
  const dispatch = source.dispatch;
  const local = useListMeta(meta, source);
  const { sort, flush } = local;
  const notices = useNoticeQueue([
    { key: 'local', notice: local.notices[0], acknowledge: local.dismissNotice },
    {
      key: 'list',
      notice: snap.notice !== undefined && snap.noticeId !== undefined ? { id: snap.noticeId, message: snap.notice } : undefined,
      acknowledge: (id) => source.clearNotice(id),
    },
  ]);
  const env = useMemo(() => ({ account, meta }), [account, meta]);
  const [details, setDetails] = useState<DetailsTarget | null>(null);
  const [panel, setPanel] = useState<Panel>();
  const [icon, setIcon] = useState<string>();
  const { selection, setSelection, toggle } = useSelection();
  const [position, setPosition] = useState<DraftPosition>();
  // The last new row's, for the next Return: of pasted lines, and on Android, more than one can come at once.
  const placed = useRef<DraftPosition>(undefined);
  // Search this list: undefined while the bottom search field is closed. Bumping the key
  // remounts an open field, which focuses it again.
  const [search, setSearch] = useState<string>();
  const [searchKey, setSearchKey] = useState(0);
  const { batch, setBatch, moving, run: runMove, running: moveRunning } = useMoveBatch(source, account);
  // A batch is kept for Retry only while its sheet is open (a native dismissal can close it mid-move).
  if (batch && !panel && !moving) setBatch(undefined);
  const latest = useRef({ state, rows: [] as VisibleRow[], locked: false });
  const { drafts, retiringUid, retiring, editing } = useKeyboardHandoff(source, latest, {
    // Sorting never moves the row being typed in, although its title is stored by now.
    onSave() {
      const { editingUid: uid } = source.getSnapshot().ui;
      if (uid && sort !== 'manual') setPosition(now => now?.uid === uid ? now : { uid, order: latest.current.rows.map(keyExtractor) });
    },
  });
  const draft = activePosition(position, state.editingUid, retiringUid);
  // A later edit of a saved reminder must use the current sort.
  if (position && !draft) setPosition(undefined);
  const [lingering, linger] = useLingeringCompletion();
  const refresh = () => sync?.().catch(() => {});
  const { rows, targets, shown, filtering } = useListRows({
    state, retiring, retiringUid, lingering, sort, draft, ready: local.ready, search,
  });
  // The titles typed when the list was deleted elsewhere. They stay on the screen, also once the list is back.
  const [typed, setTyped] = useState<string>();
  // At once, as long as the fields are there.
  useEffect(() => source.subscribe(() => {
    if (!source.getSnapshot().gone) return;
    const title = editing.unsaved(latest.current.state.tasks);
    if (title) setTyped(now => now === undefined || now === title ? title : now + '\n' + title);
    editing.abandon();
  }), [source, editing]);
  // Something may have been opening just then.
  useEffect(() => { if (!gone) editing.resume(); }, [gone, editing]);
  const actions = useRowActions({ controller: source, latest, editing, drafts, linger, readOnly, accent });
  // The rows' callbacks keep their identity, or on iOS every row of the list would render on each change.
  const rowActions = useMemo(() => ({
    ...actions,
    submitTitle(uid: string, title: string, orAdd?: boolean) {
      let order = sort === 'manual' ? undefined : latest.current.rows.map(keyExtractor);
      if (order && !order.includes(uid) && placed.current?.uid === uid && placed.current.order) {
        const { after, order: before } = placed.current;
        order = before.flatMap(id => id === after ? [id, uid] : [id]);
      }
      const next = actions.submitTitle(uid, title, orAdd);
      const { tasks, editingUid } = source.getSnapshot().ui;
      if (title.trim() && editingUid && editingUid !== uid && tasks[editingUid]?.title === '')
        setPosition(placed.current = { uid: editingUid, after: uid, order });
      return next;
    },
  }), [actions, source, sort]);
  const apply = useBulkApply(source, linger);
  const ids = selection ? [...selection].filter((id) => state.tasks[id]) : [];
  // Nothing in a list that is gone can be searched, selected or set.
  if (gone) {
    if (selection) setSelection(undefined);
    if (search !== undefined) setSearch(undefined);
    if (panel && !moving) setPanel(undefined);
  }
  const locked = !local.ready || gone || moving || !!details || !!panel;
  useLayoutEffect(() => {
    latest.current = { state, rows, locked };
  }, [state, rows, locked]);
  async function open(next: Panel) {
    if (
      locked ||
      moveRunning() ||
      (!selection && !(await editing.suspend()))
    )
      return;
    await flush();
    if (next.kind === 'info') setIcon((await meta.getIcon(listId).catch(() => undefined)) ?? undefined);
    setPanel(next);
  }
  const openDetails = useCallback(async (uid: string) => {
    const typed = drafts.get(uid) ?? latest.current.state.tasks[uid]?.title ?? '';
    if (latest.current.locked || (!readOnly && !typed.trim()) || !(await editing.suspend())) return;
    await flush();
    setDetails({ listId, uid });
  }, [drafts, editing, flush, listId, readOnly]);
  function finish() {
    editing.resume();
    setSelection(undefined);
  }
  const showBubble = !readOnly && !locked && !selection && search === undefined;
  const editable = !readOnly && !selection && !locked;
  /** The + button. */
  function addTask() {
    if (editing.blocked()) return;
    editing.handOffToNewRow();
    if (dispatch({ type: 'addAtEnd' })) {
      const uid = source.getSnapshot().ui.editingUid;
      if (uid) setPosition({ uid });
    }
  }
  function closeDetails() {
    editing.resume();
    setDetails(null);
  }
  function closePanel(success: boolean) {
    setPanel(undefined);
    if (success || !selection) finish();
  }
  async function openSearch() {
    if (locked || selection) return;
    // Commit the row being edited first: the search field takes the keyboard.
    if (!(await editing.suspend())) return;
    editing.resume();
    if (search === undefined) setSearch('');
    else setSearchKey((key) => key + 1);
  }
  async function select(active: boolean) {
    if (!active) finish();
    else if (gone) return;
    else if (await editing.suspend()) {
      setSearch(undefined);
      setSelection(new Set());
    }
  }
  return {
    name, accent, state, readOnly, gone, typed, local, sort, notices, env, details, openDetails, closeDetails, panel, open, closePanel, icon,
    selection, toggle, select, ids, apply, search, setSearch, searchKey, openSearch, batch, runMove, moving,
    retiringUid, editing, refresh, rows, targets, shown, filtering, locked, showBubble, editable, rowActions, addTask,
    setPreferences(next: Sort, showCompleted: boolean) {
      // Another sort counts at once. The menu itself has taken the focus, so `onSave` holds the old order.
      if (next !== sort) setPosition(now => now?.order && !now.after ? undefined : now);
      return local.preferences({ sort: next, showCompleted });
    },
    selectAll: () => setSelection(new Set(rows.map(keyExtractor))),
    completeSelected: () => {
      if (apply(ids, 'complete')) finish();
    },
  };
}
