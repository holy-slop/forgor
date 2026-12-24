import { actOnCard } from './features/smart/card';
import { Host, NavigationDestination, NavigationStack, ZStack } from '@expo/ui/swift-ui';
import { SmartScreen } from './features/smart/SmartScreen';
import { confirmDiscard } from './features/auth/signOut';
import { ExpiredSession } from './features/auth/ExpiredSession';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Alert } from 'react-native';

import { authHeader, type NextcloudAccount } from './data/account';
import { AccountStore } from './data/accountStore';
import { AccountRuntime } from './data/accountRuntime';
import { BoardListController, DeckBoardController, DeckDueItemsSource, type BoardControllerFor, type DeckBoard } from './data/deck';
import { createDemoStore, DEMO_LISTS, MemoryListCollections, createDemoDeckStore } from './data/demo';
import { LocalMeta, MemoryKeyValueStore } from './data/local';
import { localSync } from './data/sync/scheduler';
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
import { HomeScreen, type HomeServices } from './features/home/HomeScreen';
import { createListDeletion, ListDeletionContext, type ListDeletion } from './features/home/listDeletion';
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

function Demo({ onLeave }: { onLeave: () => void }) {
  const services = useMemo(() => {
    const local = new MemoryKeyValueStore();
    const todos = createDemoStore();
    const lists = new MemoryListCollections(DEMO_LISTS, (url) => todos.addList(url));
    const deck = createDemoDeckStore();
    const store = new AccountStore({ local, todos, lists, dueItems: new DeckDueItemsSource(deck) });
    const boards = new BoardListController({ api: deck, conflicts: store.conflicts });
    store.countPending(boards);
    return { store, deck, meta: new LocalMeta(local), boards, ...demoSync(store, boards) };
  }, []);
  const leave = useCallback(() => confirmLeaveDemo(onLeave), [onLeave]);
  return <SignedIn services={services} signOutLabel="Leave demo" onSignOut={leave} />;
}

/**
 * A list route keeps the controller and name it opened with: when discovery drops the list, the
 * screen shows that it is unavailable (W8g I1) instead of the route turning blank. A list created
 * here whose slug was taken moves to the address it got: the route follows it.
 */
function TaskListRoute({ url, services, deletion, leave }: {
  url: string; services: HomeServices; deletion: ListDeletion; leave: (url: string) => void;
}) {
  const { store } = services;
  const { collections } = store;
  const open = (at: string) => ({ url: at, controller: store.controllerFor(at), info: store.listInfo(at) });
  const [opened, setOpened] = useState(() => open(collections.current(url)));
  // Followed from the list it shows, so another list later found at the route's URL doesn't take over.
  const current = useSyncExternalStore(collections.subscribe, () => collections.current(opened.url));
  if (opened.url !== current) setOpened({ ...open(current), info: store.listInfo(current) ?? opened.info });
  // Delete List in its settings (spec 26) goes through Home's removal. A list the server no longer
  // has counts as deleted even if local cleanup failed: Home retries that.
  const deleteList = useCallback(async () => {
    const failure = await deletion.remove(current);
    return failure && store.getSnapshot().lists.some(l => l.url === current) ? failure : undefined;
  }, [deletion, store, current]);
  return (
    <TaskListScreen controller={opened.controller} title={opened.info?.displayName ?? ''}
      color={opened.info?.color} services={services} deleteList={deleteList} onDeleted={() => leave(url)} />
  );
}

/** The demo's board controllers, for its sync passes' tag-edit replay (the account's runtime has its own). */
type ReplayTo = { set(controllerFor: BoardControllerFor): void };

/**
 * The demo's scheduler: never offline and never started (no timers to stop), so Home's passes read
 * the sample data. Tag edits made without a board listing are planned again over the next one, on
 * the screen's board controllers (`replayTo`, set by SignedIn), as the account's runtime does.
 */
function demoSync(store: AccountStore, boards: BoardListController) {
  let to: BoardControllerFor | undefined;
  const replayTo: ReplayTo = { set: (controllerFor) => { to = controllerFor; } };
  const sync = localSync(store, boards, {
    replay: (listing) => to ? store.tagEdits.replay(listing, to) : Promise.resolve(),
  });
  return { sync, replayTo };
}

function SignedIn({ services, signOutLabel, onSignOut }: {
  services: HomeServices & { replayTo?: ReplayTo };
  signOutLabel: string;
  onSignOut: () => void;
}) {
  const { store, deck } = services;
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
  const [controllers] = useState(() => services instanceof AccountRuntime
    ? services.controllers : new Map<number, DeckBoardController>());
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
      .catch(() => reportFailure('Could not refresh due cards. Refresh the list to try again.'));
  }, [openCard, controllers, store, reportFailure, boardList]);
  // A smart route opens a card only while it is still the top screen.
  const top = useRef<string | undefined>(undefined);
  useEffect(() => { top.current = path.at(-1); }, [path]);
  const updateHome = useCallback((id: number, board?: DeckBoard) => {
    if (!board) {
      setPath(path => routeBoard(path[0]) === id ? [] : path);
      // The demo's own controllers go with their board (the account's are the runtime's to dispose).
      if (!(services instanceof AccountRuntime)) controllers.get(id)?.dispose();
      controllers.delete(id);
      // Its card sheet goes with it (else every board would stay inactive behind no sheet).
      setOpenCard(current => current && boardList.controllerId(current.boardId) === id ? null : current);
    }
    // The account's runtime keeps its board list up to date itself.
    if (!(services instanceof AccountRuntime)) boardList.noteCommit(id, board);
  }, [services, controllers, boardList, routeBoard]);

  // The demo's boards created here move to their server id with their controllers, as the
  // account's runtime moves its own (`controllerId` leads there while they move).
  useEffect(() => services instanceof AccountRuntime ? undefined : boardList.attach({
    created: async (temp, id, _board, done) => {
      const controller = controllers.get(temp);
      if (controller && !controllers.has(id)) await boardList.moveController(controllers, controller, temp, id, done);
      else boardList.follow(temp, id);
      await services.meta.moveBoardPrefs(temp, id).catch(() => undefined);
    },
    discarded: async (temp) => {
      updateHome(temp);
      await services.meta.forgetBoard(temp).catch(() => undefined);
    },
    controller: (id) => controllers.get(id),
  }), [services, boardList, controllers, updateHome]);

  // A signed-in account's board controllers share its records (they show from the board cache).
  useEffect(() => services instanceof AccountRuntime
    ? services.presentBoards({ onBoardCommit: updateHome, onWriteFailure: reportFailure })
    : undefined, [services, updateHome, reportFailure]);
  // Stable, so a tag view keeps its board subscriptions across renders.
  const boardController = useCallback((board: DeckBoard) => {
    if (services instanceof AccountRuntime) return services.boardController(board.id, board);
    const id = boardList.controllerId(board.id);
    let controller = controllers.get(id);
    if (!controller) {
      const made: DeckBoardController = new DeckBoardController(deck, { ...board, id }, {
        // Conflicts go where the lists' go (the demo store's center).
        conflicts: store.conflicts,
        // Its id now: a board created here commits under its server id.
        onBoardCommit: saved => updateHome(made.boardId, saved),
        onWriteFailure: reportFailure,
      });
      controller = made;
      controllers.set(id, controller);
    }
    return controller;
  }, [services, controllers, deck, store, updateHome, reportFailure, boardList]);

  useEffect(() => {
    services.replayTo?.set(boardController);
  }, [services, boardController]);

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
      return <TaskListRoute key={url} url={url} services={services} deletion={deletion} leave={leaveList} />;
    }
    if (value.startsWith('deck:')) {
      const id = routeBoard(value);
      const board = boards.find(b => b.id === id);
      if (!board) return null;
      const controller = boardController(board);
      return <DeckBoardScreen controller={controller} meta={services.meta} onOpen={openCardSheet} sync={fullSync}
        active={path.at(-1) === value && !sheetController} />;
    }
    return <SmartScreen services={services} route={value} active={path.at(-1) === value}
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
        <HomeScreen services={services} boards={boards} boardController={boardController}
          onTagEdited={() => { for (const c of controllers.values()) c.refresh().catch(() => {}); }}
          navigate={navigate} active={!path.length} signOutLabel={signOutLabel} onSignOut={onSignOut}
          conflicts={homeConflicts} />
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
