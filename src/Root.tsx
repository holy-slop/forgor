import { actOnCard } from './features/smart/card';
import { Host, NavigationDestination, NavigationStack, ZStack } from '@expo/ui/swift-ui';
import { SmartScreen } from './features/smart/SmartScreen';
import { confirmDiscard } from './features/auth/signOut';
import { ExpiredSession } from './features/auth/ExpiredSession';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Alert } from 'react-native';

import { authHeader, type NextcloudAccount } from './data/account';
import { AccountRuntime } from './data/accountRuntime';
import type { DeckBoard } from './data/deck';
import { createDemo, type DemoFaults } from './data/demo';
import type { SyncedAccount } from './data/syncedAccount';
import { errorCategory } from './data/errorText';
import { revokeAppPassword } from './data/loginFlow';
import { forgetAccount, loadStoredAccount, storeAccount } from './platform/accountStorage';
import { onForeground } from './platform/appState';
import { networkConnectivity } from './platform/connectivity';
import { createAccountStorage } from './platform/localMeta';
import { openAccountRecords } from './platform/syncStore';
import { CardDetailsSheet } from './features/deck/CardDetailsSheet';
import { ConflictSheet } from './features/conflicts/ConflictSheet';
import { useConflictPrompt } from './features/conflicts/useConflictPrompt';
import { DeckBoardScreen } from './features/deck/DeckBoardScreen';
import { HomeScreen } from './features/home/HomeScreen';
import { createListDeletion, ListDeletionContext, type ListDeletion } from './features/home/listDeletion';
import { saveList } from './features/home/operations';
import type { Draft, HomeServices as HomeServicesType } from './features/home/useHome';
import { accountSourceFor } from './accountStoreSource';
import { LoginScreen } from './features/auth/LoginScreen';
import { TaskListScreen } from './features/tasks/TaskListScreen';
import { TagColorContext } from './ui/TagColorContext';
import { NoticeAlert } from './ui/components/NoticeAlert';
import { LoadingState } from './ui/components/States';

type AccountStorage = ReturnType<typeof createAccountStorage> & { records: ReturnType<typeof openAccountRecords> };

/** An alert with only Retry; resolves when it is tapped. */
const askRetry = (title: string) =>
  new Promise<void>(resolve => Alert.alert(title, undefined, [{ text: 'Retry', onPress: () => resolve() }]));

/** Runs `action` until it succeeds: after each failure an alert offers Retry. */
async function retrying(action: () => Promise<void>, title: string) {
  for (;;) {
    try {
      return await action();
    } catch {
      await askRetry(title);
    }
  }
}

const CLEAR_FAILED = "Could not remove this account's data.";

/**
 * Discards an account's runtime (sign-out or switching): its unsent work and its records on the
 * device go, so signing in to it again later sends nothing that was discarded.
 */
async function discardAccount(runtime: AccountRuntime, cleanup: () => Promise<void> = async () => {}) {
  try {
    await runtime.discard(cleanup);
  } catch {
    // Only clearing the records can fail here (the runtime has stopped): ask, then try that again.
    await askRetry(CLEAR_FAILED);
    await retrying(() => runtime.clearRecords(), CLEAR_FAILED);
  }
}

/** Home's services plus the old store, which the list route still follows (a list created here can move to another URL). */
type RootServices = HomeServicesType & { store: SyncedAccount['store']; sync: NonNullable<HomeServicesType['sync']> };

type Session = { kind: 'nextcloud'; generation: number; account: NextcloudAccount; runtime: AccountRuntime; expired: boolean }
  | { kind: 'demo' };

/** Signed out -> Login Flow v2 (or demo); signed in -> lists -> (task list | Deck board). */
export function Root() {
  // One SQLite-backed storage per account, kept across sign-outs of the session (not of the app).
  const [accounts] = useState(() => new Map<string, AccountStorage>());
  const generation = useRef(0);
  const active = useRef<AccountRuntime | null>(null);
  const [session, setSession] = useState<Session | null | undefined>(undefined);

  const startSession = useCallback((account: NextcloudAccount) => {
    active.current?.dispose();
    const key = JSON.stringify([account.server, account.loginName]);
    const storage = accounts.get(key) ?? { ...createAccountStorage(account), records: openAccountRecords(account) };
    accounts.set(key, storage);
    // The runtime owns its connectivity (disposed with it) and listens to the foreground.
    const runtime = new AccountRuntime(account, { ...storage, connectivity: networkConnectivity(), onForeground }, () => {
      setSession(current => current?.kind === 'nextcloud' && current.runtime === runtime
        ? { ...current, expired: true } : current);
    });
    active.current = runtime;
    // The account shows from its records before any request (offline too); then the scheduler's
    // launch pass, and its triggers from then on.
    runtime.start();
    setSession({ kind: 'nextcloud', runtime, generation: ++generation.current, account, expired: false });
  }, [accounts]);

  useEffect(() => {
    loadStoredAccount()
      .then((account) => account ? startSession(account) : setSession(null))
      .catch(() => setSession(null));
  }, [startSession]);

  const signIn = useCallback(async (account: NextcloudAccount) => {
    const previous = active.current;
    // Persist a matching login before waking paused writes. A different login
    // must stay out of Keychain until the user agrees to switch.
    if (session?.kind === 'nextcloud' && session.runtime === previous &&
        session.account.server === account.server && session.account.loginName === account.loginName) {
      await storeAccount(account);
      if (previous.resume(account)) {
        setSession({ ...session, account, expired: false });
        return true;
      }
      await forgetAccount();
    }
    async function replace() {
      if (previous !== active.current) return false;
      // The discarded account's records go before the new session starts (same account too).
      if (previous) await discardAccount(previous);
      await storeAccount(account);
      startSession(account);
      return true;
    }
    return previous ? confirmDiscard(previous, replace, 'switch') : replace();
  }, [session, startSession]);

  const signOut = useCallback(async () => {
    if (session?.kind === 'nextcloud') {
      const { account, runtime, expired } = session;
      async function discard() {
        if (runtime !== active.current) return false;
        await discardAccount(runtime, async () => {
          if (expired) return; // ExpiredSession already cleared Keychain before prompting.
          await retrying(forgetAccount, 'Could not remove the saved account.');
          void revokeAppPassword(account, authHeader(account)).catch(() => {});
        });
        active.current = null;
        setSession(null);
        return true;
      }
      return confirmDiscard(runtime, discard);
    }
    setSession(null);
    return true;
  }, [session]);

  return (
    <Host style={{ flex: 1 }}>
      {session === undefined ? (
        <LoadingState />
      ) : session === null ? (
        <LoginScreen onSignedIn={signIn} onDemo={() => setSession({ kind: 'demo' })} />
      ) : session.kind === 'demo' ? (
        <Demo onLeave={signOut} />
      ) : (
        <ZStack key={session.generation}>
          <SignedIn services={session.runtime} signOutLabel="Sign out" onSignOut={signOut} />
          {session.expired && <ExpiredSession server={session.account.server} runtime={session.runtime}
            onSignedIn={signIn} onSignOut={signOut} />}
        </ZStack>
      )}
    </Host>
  );
}

/** QA2 #21: leaving discards the sample data and every change made to it, so ask first. */
export function confirmLeaveDemo(leave: () => void) {
  Alert.alert('Leave the demo?', 'The sample lists and boards, and your changes to them, are discarded.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Leave Demo', style: 'destructive', onPress: leave },
  ]);
}

/**
 * The demo runs like an account in memory (data/demo/runtime.ts): its scheduler starts once mounted
 * and stops when the demo is left. Home's ••• menu has the Demo submenu (network switch, faults).
 */
function Demo({ onLeave }: { onLeave: () => void }) {
  const [demo] = useState(() => createDemo());
  useEffect(() => {
    demo.start();
    return () => demo.dispose();
  }, [demo]);
  const leave = useCallback(() => confirmLeaveDemo(onLeave), [onLeave]);
  return <SignedIn services={demo} demo={demo.faults} signOutLabel="Leave demo" onSignOut={leave} />;
}

/**
 * A list route keeps the controller and name it opened with: when discovery drops the list, the
 * screen shows that it is unavailable (W8g I1) instead of the route turning blank. A list created
 * here whose slug was taken moves to the address it got: the route follows it.
 */
function TaskListRoute({ url, services, deletion, leave }: {
  url: string; services: RootServices; deletion: ListDeletion; leave: (url: string) => void;
}) {
  const { store, account, meta } = services;
  const { collections } = store;
  const open = (at: string) => ({ url: at, controller: account.listSource(at), info: store.listInfo(at) });
  const [opened, setOpened] = useState(() => open(collections.current(url)));
  // Followed from the list it shows, so another list later found at the route's URL doesn't take over.
  const current = useSyncExternalStore(collections.subscribe, () => collections.current(opened.url));
  if (opened.url !== current) setOpened({ ...open(current), info: store.listInfo(current) ?? opened.info });
  // Delete List in its settings goes through Home's removal. A list the server no longer
  // has counts as deleted even if local cleanup failed: Home retries that.
  const deleteList = useCallback(async () => {
    const failure = await deletion.remove(current);
    return failure && store.getSnapshot().lists.some(l => l.url === current) ? failure : undefined;
  }, [deletion, store, current]);
  const save = useCallback(async (draft: Draft) => {
    saveList(account, draft, current);
  }, [account, current]);
  return (
    <TaskListScreen source={opened.controller} account={account} meta={meta} sync={services.sync.run} saveList={save}
      title={opened.info?.displayName ?? ''} color={opened.info?.color} deleteList={deleteList} onDeleted={() => leave(url)} />
  );
}

function SignedIn({ services, demo, signOutLabel, onSignOut }: {
  /** The account's runtime, or the demo's (the same `SyncedAccount`: one board controller factory). */
  services: SyncedAccount;
  /** Demo mode's network switch and fault hooks (Home's Demo menu). */
  demo?: DemoFaults;
  signOutLabel: string;
  onSignOut: () => void;
}) {
  const { store, deck } = services;
  // What Home, smart results and the list screens get: the account source over the runtime's
  // store, a pull's sync pass (it reads, then resends what the server refused), the old due feed
  // and pending tag edits, and the Deck members.
  const home = useMemo<RootServices>(() => ({
    store,
    deck,
    meta: services.meta,
    boards: services.boards,
    account: accountSourceFor(store, services.meta),
    sync: { run: () => services.sync.run({ full: true }).then(() => store.flush({ retry: true })) },
    due: { subscribe: store.subscribe, items: () => store.getSnapshot().dueItems, refresh: () => store.refreshDueItems() },
    tagEdits: store.tagEdits,
  }), [services, store, deck]);
  const [path, setPath] = useState<string[]>([]);
  const navigate = useCallback((value: string) => setPath([value]), []);
  // Home registers its list removal here; a deleted list's route pops back to Home.
  const [deletion] = useState(createListDeletion);
  const leaveList = useCallback((url: string) => setPath(path => path[0] === 'tasks:' + url ? [] : path), []);
  // The boards (cached; those created here too). A board created here leads to its server id once
  // it has one (`current`): its routes, card sheet and controller follow it.
  const boardList = services.boards;
  const boards = useSyncExternalStore(boardList.subscribe, () => boardList.getSnapshot().boards);
  const routeBoard = useCallback((value: string | undefined) =>
    value?.startsWith('deck:') ? boardList.current(Number(value.slice(5))) : undefined, [boardList]);

  const deckLabels = useMemo(() => boards.flatMap(b => b.labels), [boards]);

  const [failures, setFailures] = useState<{ id: number; message: string }[]>([]);
  const failure = failures[0];
  const reportFailure = useCallback((message: string) => {
    setFailures(queue => [...queue, { id: (queue.at(-1)?.id ?? 0) + 1, message }]);
  }, []);
  const { controllers } = services;
  // Cards open in a details sheet over the current screen (board or smart results).
  const [openCard, setOpenCard] = useState<{ boardId: number; cardId: number } | null>(null);
  const openCardSheet = useCallback((boardId: number, cardId: number) => setOpenCard({ boardId, cardId }), []);
  // The sheet's Done queued its writes: send them, then rebuild the account's due feed (Today,
  // Scheduled and their counts).
  const closeCard = useCallback(() => {
    const controller = openCard && controllers.get(boardList.controllerId(openCard.boardId));
    setOpenCard(null);
    if (!controller) return;
    void controller.flush()
      .then(() => store.refreshDueItems())
      .catch((err) => {
        // Offline is silent: the writes wait and sync once back online.
        if (errorCategory(err) !== 'offline') reportFailure('Could not refresh due cards. Refresh the list to try again.');
      });
  }, [openCard, controllers, store, reportFailure, boardList]);
  // A smart route opens a card only while it is still the top screen.
  const top = useRef<string | undefined>(undefined);
  useEffect(() => { top.current = path.at(-1); }, [path]);
  // The runtime keeps its board list up to date itself (the demo's too).
  const updateHome = useCallback((id: number, board?: DeckBoard) => {
    if (board) return;
    setPath(path => routeBoard(path[0]) === id ? [] : path);
    controllers.delete(id);
    // Its card sheet goes with it (else every board would stay inactive behind no sheet).
    setOpenCard(current => current && boardList.controllerId(current.boardId) === id ? null : current);
  }, [controllers, boardList, routeBoard]);

  // The board controllers share the account's records (they show from the board cache).
  useEffect(() => services.presentBoards({ onBoardCommit: updateHome, onWriteFailure: reportFailure }),
    [services, updateHome, reportFailure]);
  // Stable, so a tag view keeps its board subscriptions across renders.
  const boardController = useCallback((board: DeckBoard) => services.boardController(board.id, board), [services]);

  const sheetController = openCard ? controllers.get(boardList.controllerId(openCard.boardId)) : undefined;
  // The account's conflicts (the demo's too): the editor opens by itself when there are new ones
  // and nothing is being edited, and from Home's ••• menu.
  const conflictPrompt = useConflictPrompt(store.conflicts);
  const homeConflicts = useMemo(() => ({ count: conflictPrompt.count, open: conflictPrompt.open }),
    [conflictPrompt.count, conflictPrompt.open]);
  const taskTitle = useCallback((listUrl: string, uid: string) => store.task(listUrl, uid)?.title, [store]);
  const fullSync = useCallback(() => services.sync.run({ full: true }), [services]);

  const destination = (value: string) => {
    if (value.startsWith('tasks:')) {
      const url = value.slice('tasks:'.length);
      return <TaskListRoute key={url} url={url} services={home} deletion={deletion} leave={leaveList} />;
    }
    if (value.startsWith('deck:')) {
      const id = routeBoard(value);
      const board = boards.find(b => b.id === id);
      if (!board) return null;
      const controller = boardController(board);
      return <DeckBoardScreen controller={controller} meta={services.meta} onOpen={openCardSheet} sync={fullSync}
        active={path.at(-1) === value && !sheetController} />;
    }
    return <SmartScreen services={home} route={value} active={path.at(-1) === value}
      close={() => setPath(current => current.at(-1) === value ? [] : current)}
      deck={{ boards, controllerFor: boardController, open: (boardId, cardId) => {
        if (top.current === value) openCardSheet(boardId, cardId);
      } }}
      card={async (item, done) => {
        await actOnCard(deck, boards, boardController, item, done, (boardId, cardId) => {
          if (top.current === value) openCardSheet(boardId, cardId);
        });
        if (done) await store.refreshDueItems();
      }} />;
  };

  return (
    <TagColorContext.Provider value={deckLabels}>
    <ListDeletionContext.Provider value={deletion}>
    <ZStack>
      <NavigationStack path={path} onPathChange={setPath}>
        <HomeScreen services={home} boards={boards} boardController={boardController}
          onTagEdited={() => { for (const c of controllers.values()) c.refresh().catch(() => {}); }}
          navigate={navigate} active={!path.length} signOutLabel={signOutLabel} onSignOut={onSignOut}
          conflicts={homeConflicts} demo={demo} />
        {path.map((value) => (
          <NavigationDestination key={value} value={value}>
            {destination(value)}
          </NavigationDestination>
        ))}
      </NavigationStack>
      {sheetController ? (
        <CardDetailsSheet controller={sheetController} cardId={openCard?.cardId ?? null} onClose={closeCard}
          meta={services.meta} />
      ) : null}
      <ConflictSheet center={store.conflicts} isPresented={conflictPrompt.shown} onClose={conflictPrompt.close}
        taskTitle={taskTitle} />
      <NoticeAlert key={failure?.id} title="Deck" message={failure?.message}
        onDismiss={() => setFailures(queue => queue[0] === failure ? queue.slice(1) : queue)} />
    </ZStack>
    </ListDeletionContext.Provider>
    </TagColorContext.Provider>
  );
}
