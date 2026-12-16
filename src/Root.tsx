import { Host, NavigationDestination, NavigationStack, ZStack } from '@expo/ui/swift-ui';
import { ExpiredSession } from './features/auth/ExpiredSession';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { authHeader, redact, type NextcloudAccount } from './data/account';
import { AccountStore } from './data/accountStore';
import { createCalDav } from './data/caldav';
import { LocalMeta, MemoryKeyValueStore } from './data/local';
import { createDemoDeckStore } from './data/demo/deckBoard';
import { createDeckClient, DeckBoardController, DeckDueItemsSource, type DeckApi, type DeckBoard } from './data/deck';
import { createDemoStore, DEMO_LISTS } from './data/demo';
import { revokeAppPassword } from './data/loginFlow';
import { sessionAction } from './data/session';
import { accountLocalStore, forgetAccount, loadStoredAccount, storeAccount } from './platform/accountStorage';
import { DeckBoardScreen, CardScreen } from './features/deck/DeckBoardScreen';
import { HomeScreen, type HomeData } from './features/home/HomeScreen';
import { LoginScreen } from './features/auth/LoginScreen';
import { TaskListScreen } from './features/tasks/TaskListScreen';
import { NoticeAlert } from './ui/components/NoticeAlert';
import { LoadingState } from './ui/components/States';

type Session = { kind: 'nextcloud'; generation: number; account: NextcloudAccount; meta: LocalMeta } | { kind: 'demo' }
  | { kind: 'expired'; server: string };

/** Signed out -> Login Flow v2 (or demo); signed in -> lists -> (task list | Deck board). */
export function Root() {
  // F1b merge point: replace the per-account memory store with the scoped SQLite store.
  const [accounts] = useState(() => new Map<string, LocalMeta>());
  const generation = useRef(0);
  const [session, setSession] = useState<Session | null | undefined>(undefined);

  const startSession = useCallback((account: NextcloudAccount) => {
    // A fresh object also scopes expire's identity check to this sign-in.
    const key = JSON.stringify([account.server, account.loginName]);
    const meta = accounts.get(key) ?? new LocalMeta(new MemoryKeyValueStore());
    accounts.set(key, meta);
    setSession({ kind: 'nextcloud', meta, generation: ++generation.current, account: { ...account } });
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
        <Nextcloud meta={session.meta} key={session.generation} onExpired={expire} account={session.account} onSignOut={signOut} />
      )}
    </Host>
  );
}

function Nextcloud({ account: stored, meta, onSignOut, onExpired }: {
  meta: LocalMeta;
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
  const deck = useMemo(() => createDeckClient(account), [account]);
  const store = useMemo(() => {
    const caldav = createCalDav(account);
    return new AccountStore({
      local: accountLocalStore(account),
      todos: caldav.todos,
      lists: caldav.lists,
      dueItems: new DeckDueItemsSource(deck),
    });
  }, [account, deck]);
  const load = useCallback(() => fetchHome(store, account, deck), [store, account, deck]);
  return <SignedIn meta={meta} store={store} load={load} deck={deck} signOutLabel="Sign out" onSignOut={onSignOut} />;
}

function Demo({ onLeave }: { onLeave: () => void }) {
  // A fresh store per demo session: leaving the demo throws every change away.
  const [meta] = useState(() => new LocalMeta(new MemoryKeyValueStore()));
  const store = useMemo(() => new AccountStore({
    local: new MemoryKeyValueStore(),
    todos: createDemoStore(),
    lists: { listTaskLists: async () => DEMO_LISTS },
  }), []);
  const deck = useMemo(() => createDemoDeckStore(), []);
  const load = useCallback(async (): Promise<HomeData> => {
    await store.refresh();
    return { lists: [...store.getSnapshot().lists], boards: await deck.listBoards(), loading: false };
  }, [store, deck]);
  return <SignedIn meta={meta} deck={deck} store={store} load={load} signOutLabel="Leave demo" onSignOut={onLeave} />;
}

function SignedIn({
  meta,
  store,
  load,
  deck,
  signOutLabel,
  onSignOut,
}: {
  meta: LocalMeta;
  store: AccountStore;
  load: () => Promise<HomeData>;
  deck: DeckApi;
  signOutLabel: string;
  onSignOut: () => void;
}) {
  const [path, setPath] = useState<string[]>([]);
  const [data, setData] = useState<HomeData>({ lists: [], boards: [], loading: true });

  const refresh = useCallback(() => load().then(setData), [load]);

  useEffect(() => {
    load().then(setData);
  }, [load]);

  const [failures, setFailures] = useState<{ id: number; message: string }[]>([]);
  const failure = failures[0];
  const [boards] = useState(() => new Map<number, DeckBoardController>());
  const openCard = useCallback((board: number, card: number) => {
    setPath(current => [...current, `card:${board}:${card}`]);
  }, []);
  const updateHome = useCallback((id: number, board?: DeckBoard) => {
    if (!board) {
      setPath(path => path[0] === `deck:${id}` ? [] : path);
      boards.delete(id);
    }
    setData(current => ({
      ...current,
      boards: board ? current.boards.map(b => b.id === id ? board : b) : current.boards.filter(b => b.id !== id),
    }));
  }, [boards]);

  const destination = (value: string) => {
    if (value.startsWith('tasks:')) {
      const url = value.slice('tasks:'.length);
      const info = data.lists.find((l) => l.url === url);
      if (!info) return null;
      return (
        <TaskListScreen
          controller={store.controllerFor(url)}
          title={info.displayName}
          color={info.color}
        />
      );
    }
    if (value.startsWith('deck:')) {
      const id = Number(value.slice(5));
      const board = data.boards.find(b => b.id === id);
      if (!board) return null;
      let controller = boards.get(id);
      if (!controller) {
        controller = new DeckBoardController(deck, board, {
          onBoardCommit: saved => updateHome(id, saved),
          onWriteFailure: message => setFailures(queue => [...queue, { id: (queue.at(-1)?.id ?? 0) + 1, message }]),
        });
        boards.set(id, controller);
      }
      return <DeckBoardScreen controller={controller} meta={meta}
        onOpen={openCard} />;
    }
    if (value.startsWith('card:')) {
      const [, board, id] = value.split(':');
      const controller = boards.get(Number(board));
      return controller ? <CardScreen controller={controller} id={Number(id)} /> : null;
    }
    return null;
  };

  return (
    <ZStack>
      <NavigationStack path={path} onPathChange={setPath}>
        <HomeScreen data={data} onRefresh={refresh} signOutLabel={signOutLabel} onSignOut={onSignOut} />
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

/** The account store loads every list (tasks included, in parallel); Deck boards alongside. */
async function fetchHome(store: AccountStore, account: NextcloudAccount, deck: DeckApi): Promise<HomeData> {
  const [, boards] = await Promise.allSettled([store.refresh(), deck.listBoards()]);
  const { lists, error } = store.getSnapshot();
  const message = (r: PromiseRejectedResult) =>
    redact(r.reason instanceof Error ? r.reason.message : String(r.reason), account);
  return {
    lists: [...lists],
    listsError: error ? redact(error, account) : undefined,
    boards: boards.status === 'fulfilled' ? boards.value : [],
    deckError: boards.status === 'rejected' ? message(boards) : undefined,
    loading: false,
  };
}
