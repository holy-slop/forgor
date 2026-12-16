import { Host, NavigationDestination, NavigationStack, ZStack } from '@expo/ui/swift-ui';
import { SmartScreen } from './features/smart/SmartScreen';
import { ExpiredSession } from './features/auth/ExpiredSession';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { authHeader, type NextcloudAccount } from './data/account';
import { AccountStore } from './data/accountStore';
import { createCalDav } from './data/caldav';
import { createDeckClient, DeckBoardController, DeckDueItemsSource, type DeckBoard } from './data/deck';
import { createDemoStore, DEMO_LISTS, MemoryListCollections, createDemoDeckStore } from './data/demo';
import { LocalMeta, MemoryKeyValueStore } from './data/local';
import { revokeAppPassword } from './data/loginFlow';
import { sessionAction } from './data/session';
import { forgetAccount, loadStoredAccount, storeAccount } from './platform/accountStorage';
import { createAccountStorage } from './platform/localMeta';
import { useDescriptionNavigation } from './features/deck/CardDescription';
import { CardScreen } from './features/deck/CardScreen';
import { DeckBoardScreen } from './features/deck/DeckBoardScreen';
import { HomeScreen, type HomeServices } from './features/home/HomeScreen';
import { LoginScreen } from './features/auth/LoginScreen';
import { TaskListScreen } from './features/tasks/TaskListScreen';
import { NoticeAlert } from './ui/components/NoticeAlert';
import { LoadingState } from './ui/components/States';

type AccountStorage = ReturnType<typeof createAccountStorage>;

type Session = { kind: 'nextcloud'; generation: number; account: NextcloudAccount; storage: AccountStorage } | { kind: 'demo' }
  | { kind: 'expired'; server: string };

/** Signed out -> Login Flow v2 (or demo); signed in -> lists -> (task list | Deck board). */
export function Root() {
  // One SQLite-backed storage per account, kept across sign-outs of the session (not of the app).
  const [accounts] = useState(() => new Map<string, AccountStorage>());
  const generation = useRef(0);
  const [session, setSession] = useState<Session | null | undefined>(undefined);

  const startSession = useCallback((account: NextcloudAccount) => {
    // A fresh object also scopes expire's identity check to this sign-in.
    const key = JSON.stringify([account.server, account.loginName]);
    const storage = accounts.get(key) ?? createAccountStorage(account);
    accounts.set(key, storage);
    setSession({ kind: 'nextcloud', storage, generation: ++generation.current, account: { ...account } });
  }, [accounts]);

  useEffect(() => {
    loadStoredAccount()
      .then((account) => account ? startSession(account) : setSession(null))
      .catch(() => setSession(null));
  }, [startSession]);

  const signIn = useCallback(async (account: NextcloudAccount) => {
    await storeAccount(account);
    startSession(account);
  }, [startSession]);

  const expire = useCallback((account: NextcloudAccount) => {
    setSession(current => current?.kind === 'nextcloud' && current.account === account
      ? { kind: 'expired', server: account.server }
      : current);
  }, []);

  const signOut = useCallback(async () => {
    if (session?.kind === 'nextcloud') {
      const { account } = session;
      await revokeAppPassword(account, authHeader(account)).catch(() => {});
      await forgetAccount();
    }
    setSession(null);
  }, [session]);

  return (
    <Host style={{ flex: 1 }}>
      {session === undefined ? (
        <LoadingState />
      ) : session?.kind === 'expired' ? (
        <ExpiredSession server={session.server} onSignedIn={signIn} onDemo={() => setSession({ kind: 'demo' })} />
      ) : session === null ? (
        <LoginScreen onSignedIn={signIn} onDemo={() => setSession({ kind: 'demo' })} />
      ) : session.kind === 'demo' ? (
        <Demo onLeave={signOut} />
      ) : (
        <Nextcloud storage={session.storage} key={session.generation} onExpired={expire} account={session.account} onSignOut={signOut} />
      )}
    </Host>
  );
}

function Nextcloud({ account: stored, storage, onSignOut, onExpired }: {
  storage: AccountStorage;
  account: NextcloudAccount;
  onSignOut: () => void;
  onExpired: (account: NextcloudAccount) => void;
}) {
  const account = useMemo(() => ({
    ...stored,
    report(error: unknown) {
      if (sessionAction(error) === 'sign-in') onExpired(stored);
    },
  }), [stored, onExpired]);
  const services = useMemo(() => {
    const { todos, lists } = createCalDav(account);
    const deck = createDeckClient(account);
    // Move records and LocalMeta share the account's SQLite namespace (SecureStore is too small for move records).
    const store = new AccountStore({ local: storage.local, todos, lists, dueItems: new DeckDueItemsSource(deck) });
    return { store, lists, deck, meta: storage.meta };
  }, [account, storage]);
  return <SignedIn services={services} signOutLabel="Sign out" onSignOut={onSignOut} />;
}

function Demo({ onLeave }: { onLeave: () => void }) {
  const services = useMemo(() => {
    const local = new MemoryKeyValueStore();
    const todos = createDemoStore();
    const lists = new MemoryListCollections(DEMO_LISTS);
    const deck = createDemoDeckStore();
    const store = new AccountStore({ local, todos, lists, dueItems: new DeckDueItemsSource(deck) });
    return { store, lists, deck, meta: new LocalMeta(local), registerList: (url: string) => todos.addList(url) };
  }, []);
  return <SignedIn services={services} signOutLabel="Leave demo" onSignOut={onLeave} />;
}

function SignedIn({ services, signOutLabel, onSignOut }: {
  services: HomeServices;
  signOutLabel: string;
  onSignOut: () => void;
}) {
  const { store, deck } = services;
  const [path, setPath] = useState<string[]>([]);
  const description = useDescriptionNavigation(path, setPath);
  const navigate = useCallback((value: string) => setPath([value]), []);
  const [boards, setBoards] = useState<DeckBoard[]>([]);

  const [failures, setFailures] = useState<{ id: number; message: string }[]>([]);
  const failure = failures[0];
  const [controllers] = useState(() => new Map<number, DeckBoardController>());
  // CardScreen saves its title on unmount. Wait for that controller before
  // rebuilding the account's due feed when returning to Today or Scheduled.
  const previousCardBoard = useRef<number | undefined>(undefined);
  useEffect(() => {
    const previous = previousCardBoard.current;
    previousCardBoard.current = path[1]?.startsWith('card:') ? Number(path[1].split(':')[1]) : undefined;
    if (previous !== undefined && path.length === 1 && path[0].startsWith('smart:')) {
      void controllers.get(previous)?.flush().then(() => store.refreshDueItems());
    }
  }, [path, controllers, store]);
  const openCard = useCallback((board: number, card: number) => {
    setPath(current => [...current, `card:${board}:${card}`]);
  }, []);
  const updateHome = useCallback((id: number, board?: DeckBoard) => {
    if (!board) {
      setPath(path => path[0] === `deck:${id}` ? [] : path);
      controllers.delete(id);
    }
    setBoards(current => board ? current.map(b => b.id === id ? board : b) : current.filter(b => b.id !== id));
  }, [controllers]);

  function boardController(board: DeckBoard) {
    const id = board.id;
    let controller = controllers.get(id);
    if (!controller) {
      controller = new DeckBoardController(deck, board, {
        onBoardCommit: saved => updateHome(id, saved),
        onWriteFailure: message => setFailures(queue => [...queue, { id: (queue.at(-1)?.id ?? 0) + 1, message }]),
      });
      controllers.set(id, controller);
    }
    return controller;
  }

  const destination = (value: string) => {
    if (value.startsWith('tasks:')) {
      const url = value.slice('tasks:'.length);
      const info = store.getSnapshot().lists.find((l) => l.url === url);
      if (!info) return null;
      return (
        <TaskListScreen
          controller={store.controllerFor(url)}
          title={info.displayName}
          color={info.color}
          key={url} services={services}
        />
      );
    }
    if (value.startsWith('deck:')) {
      const id = Number(value.slice(5));
      const board = boards.find(b => b.id === id);
      if (!board) return null;
      const controller = boardController(board);
      return <DeckBoardScreen controller={controller} meta={services.meta} onOpen={openCard} active={path.at(-1) === value} />;
    }
    if (value === 'description') return description.editor;
    if (value.startsWith('card:')) {
      const [, board, id] = value.split(':');
      const controller = controllers.get(Number(board));
      return controller ? <CardScreen openDescription={description.open} controller={controller} id={Number(id)}
        close={() => setPath(current => current.at(-1) === value ? current.slice(0, -1) : current)} /> : null;
    }
    return <SmartScreen services={services} route={value} active={path.at(-1) === value}
      close={() => setPath(current => current.at(-1) === value ? [] : current)}
      card={async (item, done) => {
        const board = boards.find(b => b.id === item.boardId);
        if (!board) throw new Error();
        const controller = boardController(board);
        await controller.flush();
        await controller.refresh();
        if (!controller.card(item.cardId)) throw new Error();
        if (done) {
          controller.setDone(item.cardId, true);
          await controller.flush();
          await store.refreshDueItems();
        } else {
          setPath(current => current.at(-1) === value ? [...current, `card:${board.id}:${item.cardId}`] : current);
        }
      }} />;
  };

  return (
    <ZStack>
      <NavigationStack path={path} onPathChange={description.onPathChange}>
        <HomeScreen services={services} boards={boards} setBoards={setBoards}
          navigate={navigate} active={!path.length} signOutLabel={signOutLabel} onSignOut={onSignOut} />
        {path.map((value) => (
          <NavigationDestination key={value} value={value}>
            {destination(value)}
          </NavigationDestination>
        ))}
      </NavigationStack>
      <NoticeAlert key={failure?.id} title="Deck" message={failure?.message}
        onDismiss={() => setFailures(queue => queue[0] === failure ? queue.slice(1) : queue)} />
    </ZStack>
  );
}
