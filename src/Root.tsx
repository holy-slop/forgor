import { Host, NavigationDestination, NavigationStack, ZStack } from '@expo/ui/swift-ui';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { authHeader, type NextcloudAccount } from './data/account';
import { AccountConnection, type AccountStorage } from './data/account/connection';
import { connectNextcloud } from './data/backends/nextcloud';
import type { BackendAdapter } from './data/backends/types';
import { createDemoServer } from './data/demo/server';
import { errorCategory, errorText } from './data/errorText';
import { revokeAppPassword } from './data/loginFlow';
import type { LocalMeta } from './data/local';
import { selectBoards } from './data/store/selectors';
import type { SyncStore } from './data/sync/store';
import { Workspace } from './data/workspace';
import { SyncIssuesSheet } from './features/conflicts/SyncIssuesSheet';
import { useConflictPrompt } from './features/conflicts/useConflictPrompt';
import { CardDetailsSheet } from './features/deck/CardDetailsSheet';
import { DeckBoardScreen } from './features/deck/DeckBoardScreen';
import { useBoardLabels } from './features/deck/useBoardLabels';
import { HomeScreen } from './features/home/HomeScreen';
import { createListDeletion, ListDeletionContext, type ListDeletion } from './features/home/listDeletion';
import { saveList } from './features/home/operations';
import type { Draft, HomeServices } from './features/home/useHome';
import { actOnCard } from './features/smart/card';
import { SmartScreen } from './features/smart/SmartScreen';
import { accountSourceOf, boardsSourceOf, type ListSource } from './features/sources';
import { browserLogin } from './features/auth/browserLogin';
import { TaskListScreen } from './features/tasks/TaskListScreen';
import { forgetAccount, loadStoredAccount, storeAccount } from './platform/accountStorage';
import { onBackground, onForeground } from './platform/appState';
import { networkConnectivity } from './platform/connectivity';
import { removeLegacyData } from './platform/legacyData';
import { createDeviceMeta } from './platform/localMeta';
import { openSyncStore } from './platform/syncStore';
import { TagColorContext } from './ui/TagColorContext';
import { EmptyState, LoadingState } from './ui/components/States';
import { useQuery } from './ui/useQuery';
import { WorkspaceContext } from './ui/WorkspaceContext';

/** Where the device keeps everything: the records (`forgor.db`, namespace `device`) and the device metadata. */
export interface DeviceStorage {
  records: SyncStore;
  meta: LocalMeta;
}

const openDevice = (): DeviceStorage => ({ records: openSyncStore('device'), meta: createDeviceMeta() });

/** The account's platform pieces: where the account is kept, Login Flow v2, revoking, and the adapter. */
export interface AccountPlatform {
  storage: AccountStorage;
  login: (server: string) => Promise<NextcloudAccount>;
  revoke: (account: NextcloudAccount) => Promise<void>;
  makeAdapter: (account: NextcloudAccount) => Promise<BackendAdapter>;
}

/** On the phone: SecureStore (`nextcloud.account.v1`), the browser login, and Nextcloud with Deck probed. */
const PHONE_ACCOUNT: AccountPlatform = {
  storage: { load: loadStoredAccount, store: storeAccount, forget: forgetAccount },
  login: (server) => browserLogin(server),
  revoke: (account) => revokeAppPassword(account, authHeader(account)),
  makeAdapter: connectNextcloud,
};

/** The app's log, in development builds only: categories, never names, URLs, passwords or messages. */
function log(message: string): void {
  if (__DEV__) console.info(message);
}

/**
 * The app: launches straight into Home on the device's own store, no account needed. At launch the data
 * of earlier versions goes (`removeLegacyData`, nothing is imported), then the workspace loads every
 * saved row and the device metadata before Home's first render; it never waits for a backend. The
 * workspace hears the device's network, and the app coming back to the foreground asks it for a
 * pass. Once Home has rendered, the stored account (or the demo server, if it was connected)
 * connects (`AccountConnection.restore`). `device`, `clearLegacy` and `account` are test seams.
 */
export function Root({ device = openDevice, clearLegacy = removeLegacyData, account = PHONE_ACCOUNT }: {
  device?: () => DeviceStorage;
  clearLegacy?: () => Promise<void>;
  account?: AccountPlatform;
}) {
  // Each opened workspace gets its own `Device` (keyed by `launch`), so its account connection is never another workspace's.
  const [{ workspace, launch }, setOpened] = useState<{ workspace?: Workspace; launch: number }>({ launch: 0 });
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    let opened: Workspace | undefined;
    const connectivity = networkConnectivity();
    void (async () => {
      // The old files are best effort: a failure to remove them never blocks the launch.
      await clearLegacy().catch(() => undefined);
      if (!live) return;
      opened = new Workspace({ ...device(), connectivity });
      try {
        await opened.start();
        const ready = opened;
        if (live) setOpened(({ launch }) => ({ workspace: ready, launch: launch + 1 }));
      } catch {
        if (live) setFailed(true);
      }
    })();
    return () => {
      live = false;
      connectivity.dispose();
      // What was changed is still stored before the store lets go.
      const closing = opened;
      if (closing) void closing.persisted().then(() => closing.dispose());
    };
  }, [device, clearLegacy, attempt]);

  return (
    <Host style={{ flex: 1 }}>
      {workspace ? (
        <WorkspaceContext.Provider value={workspace}>
          <Device key={launch} workspace={workspace} account={account} />
        </WorkspaceContext.Provider>
      ) : failed ? (
        <EmptyState symbol="exclamationmark.triangle" title="Couldn’t Open Your Lists"
          message="Forgor couldn’t read what it keeps on this iPhone."
          action={{ label: 'Try Again', testID: 'retry-launch', onPress: () => { setFailed(false); setAttempt(n => n + 1); } }} />
      ) : (
        <LoadingState />
      )}
    </Host>
  );
}

/**
 * A list route keeps the name and the session it opened with: when the list goes away, the screen
 * shows that it is unavailable instead of the route turning blank, and no new session is made for
 * the deleted list. A list that was not there when the route opened renders nothing.
 */
function TaskListRoute({ id, session, services, deletion, leave }: {
  id: string; session: ListSource | undefined; services: HomeServices; deletion: ListDeletion; leave: (id: string) => void;
}) {
  const { account, meta, sync } = services;
  const [opened] = useState(() => account.lists().find(l => l.id === id));
  const [source] = useState(session);
  const deleteList = useCallback(() => deletion.remove(id), [deletion, id]);
  const save = useCallback(async (draft: Draft) => { saveList(account, draft, id); }, [account, id]);
  if (!source) return null;
  return (
    <TaskListScreen source={source} account={account} meta={meta} saveList={save} sync={sync?.run}
      title={opened?.name ?? ''} color={opened?.color} deleteList={deleteList} onDeleted={() => leave(id)} />
  );
}

/**
 * Home -> (task list | smart results | board); boards and smart results open a card in one details
 * sheet, and Sync Issues (the workspace's conflicts and storage issues) shows over every screen,
 * by itself when a new issue arrives while nothing is being edited (`useConflictPrompt`) or from
 * Home's Resolve Issues (N). The account connects after Home's first render; the demo server is
 * saved whenever the app goes to the background, so an edit made just before survives the app
 * being ended.
 */
function Device({ workspace, account }: { workspace: Workspace; account: AccountPlatform }) {
  // Pull to refresh on every screen: a full pass (at once with nothing connected).
  const sync = useCallback(() => workspace.sync({ full: true }), [workspace]);
  const home = useMemo<HomeServices>(() => ({
    account: accountSourceOf(workspace), meta: workspace.meta, boards: boardsSourceOf(workspace), sync: { run: sync },
  }), [workspace, sync]);
  useEffect(() => onForeground(() => workspace.foreground()), [workspace]);
  // The account's connection, over the workspace's own records (the demo server's cloud edits read the device's rows there).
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
  // A board deleted or archived takes its route and its card sheet with it.
  const routeBoard = path[0]?.startsWith('deck:') ? path[0].slice('deck:'.length) : undefined;
  if (routeBoard !== undefined && !open.some(b => b.id === routeBoard)) setPath([]);
  if (openCard && !open.some(b => b.id === openCard.boardId)) setOpenCard(null);

  // A smart route opens a card only while it is still the top screen.
  const top = useRef<string | undefined>(undefined);
  useEffect(() => { top.current = path.at(-1); }, [path]);
  const cardSession = openCard ? workspace.existingBoardSession(openCard.boardId) : undefined;

  const destination = (value: string) => {
    if (value.startsWith('tasks:')) {
      const id = value.slice('tasks:'.length);
      return <TaskListRoute key={id} id={id} session={workspace.existingListSession(id)} services={home}
        deletion={deletion} leave={leaveList} />;
    }
    if (value.startsWith('deck:')) {
      const id = value.slice('deck:'.length);
      // A deleted board's route renders nothing while it closes (a session would outlive the board).
      const session = workspace.existingBoardSession(id);
      if (!session) return null;
      // A delete that failed shows in the board's alert; once the board is gone (only its preferences
      // stayed behind) there is nothing to show it on, so the log names it (by its category).
      const deleteBoard = () => {
        boards.delete(id).catch((error) => {
          const left = workspace.existingBoardSession(id);
          if (left) left.note(errorText(error));
          else log(`deck: forgetting a board failed: ${errorCategory(error)}`);
        });
      };
      return <DeckBoardScreen session={session} meta={workspace.meta} onOpen={openCardSheet} sync={sync}
        deleteBoard={deleteBoard} active={path.at(-1) === value && !openCard} />;
    }
    const openHere = (boardId: string, cardId: string) => {
      if (top.current === value) openCardSheet(boardId, cardId);
    };
    return <SmartScreen services={home} route={value} active={path.at(-1) === value}
      close={() => setPath(current => current.at(-1) === value ? [] : current)}
      deck={{ session: boards.session, open: openHere }}
      card={(item, done) => actOnCard(workspace, item, done, openHere)} />;
  };

  return (
    <TagColorContext.Provider value={labels}>
    <ListDeletionContext.Provider value={deletion}>
    <ZStack>
      <NavigationStack path={path} onPathChange={setPath}>
        <HomeScreen services={home} navigate={navigate} active={!path.length} issues={issues} nextcloud={nextcloud} faults={faults}
          log={log} />
        {path.map((value) => (
          <NavigationDestination key={value} value={value}>
            {destination(value)}
          </NavigationDestination>
        ))}
      </NavigationStack>
      {openCard && cardSession ? (
        <CardDetailsSheet session={cardSession} cardId={openCard.cardId}
          onClose={() => setOpenCard(null)} meta={workspace.meta} />
      ) : null}
      <SyncIssuesSheet center={workspace.conflicts} storage={workspace} isPresented={prompt.shown} onClose={prompt.close}
        taskTitle={taskTitle} />
    </ZStack>
    </ListDeletionContext.Provider>
    </TagColorContext.Provider>
  );
}
