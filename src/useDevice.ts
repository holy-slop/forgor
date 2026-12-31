import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { AccountConnection } from './data/account/connection';
import { createDemoServer } from './data/demo/server';
import { errorCategory, errorText } from './data/errorText';
import { selectBoards } from './data/store/selectors';
import type { Workspace } from './data/workspace';
import { useConflictPrompt } from './features/conflicts/useConflictPrompt';
import { useBoardLabels } from './features/deck/useBoardLabels';
import { createListDeletion, type ListDeletion } from './features/home/listDeletion';
import { saveList } from './features/home/operations';
import type { Draft, HomeServices } from './features/home/useHome';
import { accountSourceOf, boardsSourceOf, type ListSource } from './features/sources';
import { onBackground, onForeground } from './platform/appState';
import type { AccountPlatform } from './rootProps';
import { useQuery } from './ui/useQuery';

/** The app's log, in development builds only: categories, never names, URLs, passwords or messages. */
export function log(message: string): void {
  if (__DEV__) console.info(message);
}

/**
 * What a list's route shows. It keeps the name and the session it opened with: when the list goes away, the
 * screen shows that it is unavailable instead of the route turning blank, and no new session is made for
 * the deleted list. A list that was not there when the route opened has no `source`.
 */
export function useTaskListRoute({ id, session, services, deletion }: {
  id: string; session: ListSource | undefined; services: HomeServices; deletion: ListDeletion;
}) {
  const { account } = services;
  const [opened] = useState(() => account.lists().find(l => l.id === id));
  const [source] = useState(session);
  const deleteList = useCallback(() => deletion.remove(id), [deletion, id]);
  const save = useCallback(async (draft: Draft) => { saveList(account, draft, id); }, [account, id]);
  return { opened, source, deleteList, save };
}

/**
 * Everything over one opened workspace that isn't a view: Home's services, the account's connection, the
 * open route (`path`) and card sheet, and when Sync Issues shows. The account connects after Home's first
 * render; the demo server is saved whenever the app goes to the background, so an edit made just before
 * survives the app being ended.
 */
export function useDevice(workspace: Workspace, account: AccountPlatform) {
  // Pull to refresh on every screen: a full pass (at once with nothing connected).
  const sync = useCallback(() => workspace.sync({ full: true }), [workspace]);
  const home = useMemo<HomeServices>(() => ({
    account: accountSourceOf(workspace), meta: workspace.meta, boards: boardsSourceOf(workspace), sync: { run: sync },
  }), [workspace, sync]);
  useEffect(() => onForeground(() => workspace.foreground()), [workspace]);
  // The account's connection, over the workspace's own records (the demo server keeps its state there too).
  // State, not a memo: Fast Refresh keeps state but recomputes memos, and a second connection over this workspace would
  // find its backend taken. The effect's cleanup (also Fast Refresh's) disposes it, and its next run restores it again.
  const [connection] = useState(() => new AccountConnection({
    workspace, ...account, log,
    demo: () => createDemoServer({ now: () => new Date(), records: workspace.store.records, log }),
  }));
  useEffect(() => {
    void connection.restore();
    return () => connection.dispose();
  }, [connection]);
  useEffect(() => onBackground(() => void connection.flush()), [connection]);
  const state = useSyncExternalStore(connection.subscribe, () => connection.state);
  const status = useSyncExternalStore(workspace.subscribeStatus, () => workspace.status);
  const nextcloud = useMemo(() => ({ connection, expired: state.kind === 'nextcloud' && status.auth }), [connection, state, status]);
  const faults = state.kind === 'demo' ? connection.faults : undefined;
  const prompt = useConflictPrompt(workspace.conflicts, undefined, workspace);
  const issues = useMemo(() => (prompt.count ? { count: prompt.count, open: prompt.open } : undefined), [prompt.count, prompt.open]);
  const taskTitle = useCallback((listId: string, uid: string) => workspace.task(listId, uid)?.title, [workspace]);
  const { boards } = home;
  const [path, setPath] = useState<string[]>([]);
  const navigate = useCallback((value: string) => setPath([value]), []);
  // Home registers its list removal here; a deleted list's route pops back to Home.
  const [deletion] = useState(createListDeletion);
  const leaveList = useCallback((id: string) => setPath(path => path[0] === 'tasks:' + id ? [] : path), []);
  const open = useQuery(selectBoards);
  const labels = useBoardLabels();

  // Cards open in a details sheet over the current screen (board or smart results).
  const [openCard, setOpenCard] = useState<{ boardId: string; cardId: string } | null>(null);
  const openCardSheet = useCallback((boardId: string, cardId: string) => setOpenCard({ boardId, cardId }), []);
  // A board deleted here or archived takes its route and its card sheet with it. One deleted elsewhere takes only
  // the sheet: its screen says so.
  const routeBoard = path[0]?.startsWith('deck:') ? path[0].slice('deck:'.length) : undefined;
  if (routeBoard !== undefined && !open.some(b => b.id === routeBoard) && !workspace.goneBoardSession(routeBoard)) setPath([]);
  if (openCard && !open.some(b => b.id === openCard.boardId)) setOpenCard(null);

  // A smart route opens a card only while it is still the top screen.
  const top = useRef<string | undefined>(undefined);
  useEffect(() => { top.current = path.at(-1); }, [path]);
  const openCardFrom = (route: string) => (boardId: string, cardId: string) => {
    if (top.current === route) openCardSheet(boardId, cardId);
  };
  const cardSession = openCard ? workspace.existingBoardSession(openCard.boardId) : undefined;

  // A delete that failed shows in the board's alert; once the board is gone (only its preferences
  // stayed behind) there is nothing to show it on, so the log names it (by its category).
  const deleteBoard = (id: string) => {
    boards.delete(id).catch((error) => {
      const left = workspace.existingBoardSession(id);
      if (left) left.note(errorText(error));
      else log(`deck: forgetting a board failed: ${errorCategory(error)}`);
    });
  };

  return {
    home, sync, nextcloud, faults, prompt, issues, taskTitle, labels, deletion,
    path, setPath, navigate, leaveList, deleteBoard,
    openCard, cardSession, openCardSheet, openCardFrom, closeCard: () => setOpenCard(null),
  };
}
