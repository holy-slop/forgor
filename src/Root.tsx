import { Host, NavigationDestination, NavigationStack } from '@expo/ui/swift-ui';
import { ExpiredSession } from './features/auth/ExpiredSession';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { authHeader, redact, type NextcloudAccount } from './data/account';
import { AccountStore } from './data/accountStore';
import { createCalDav } from './data/caldav';
import { createDeckClient, DeckDueItemsSource, fetchBoards } from './data/deck';
import { createDemoStore, DEMO_LISTS } from './data/demo';
import { MemoryKeyValueStore } from './data/local';
import { revokeAppPassword } from './data/loginFlow';
import { sessionAction } from './data/session';
import { accountLocalStore, forgetAccount, loadStoredAccount, storeAccount } from './platform/accountStorage';
import { DeckBoardScreen } from './features/deck/DeckBoardScreen';
import { HomeScreen, type HomeData } from './features/home/HomeScreen';
import { LoginScreen } from './features/auth/LoginScreen';
import { TaskListScreen } from './features/tasks/TaskListScreen';
import { LoadingState } from './ui/components/States';

type Session = { kind: 'nextcloud'; generation: number; account: NextcloudAccount } | { kind: 'demo' }
  | { kind: 'expired'; server: string };

/** Signed out -> Login Flow v2 (or demo); signed in -> lists -> (task list | Deck board). */
export function Root() {
  const generation = useRef(0);
  const [session, setSession] = useState<Session | null | undefined>(undefined);

  const startSession = useCallback((account: NextcloudAccount) => {
    // A fresh object also scopes expire's identity check to this sign-in.
    setSession({ kind: 'nextcloud', generation: ++generation.current, account: { ...account } });
  }, []);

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
        <Nextcloud key={session.generation} onExpired={expire} account={session.account} onSignOut={signOut} />
      )}
    </Host>
  );
}

function Nextcloud({ account: stored, onSignOut, onExpired }: {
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
  const store = useMemo(() => {
    const caldav = createCalDav(account);
    return new AccountStore({
      local: accountLocalStore(account),
      todos: caldav.todos,
      lists: caldav.lists,
      dueItems: new DeckDueItemsSource(createDeckClient(account)),
    });
  }, [account]);
  const load = useCallback(() => fetchHome(store, account), [store, account]);
  return <SignedIn store={store} load={load} account={account} signOutLabel="Sign out" onSignOut={onSignOut} />;
}

function Demo({ onLeave }: { onLeave: () => void }) {
  // A fresh store per demo session: leaving the demo throws every change away.
  const store = useMemo(
    () => new AccountStore({ local: new MemoryKeyValueStore(), todos: createDemoStore(), lists: { listTaskLists: async () => DEMO_LISTS } }),
    []
  );
  const load = useCallback(async (): Promise<HomeData> => {
    await store.refresh();
    return {
      lists: [...store.getSnapshot().lists],
      boards: [],
      deckError: 'Sign in to see your Deck boards.',
      loading: false,
    };
  }, [store]);
  return <SignedIn store={store} load={load} signOutLabel="Leave demo" onSignOut={onLeave} />;
}

function SignedIn({
  store,
  load,
  account,
  signOutLabel,
  onSignOut,
}: {
  store: AccountStore;
  load: () => Promise<HomeData>;
  /** Present for a Nextcloud session (Deck needs it); absent in the demo. */
  account?: NextcloudAccount;
  signOutLabel: string;
  onSignOut: () => void;
}) {
  const [path, setPath] = useState<string[]>([]);
  const [data, setData] = useState<HomeData>({ lists: [], boards: [], loading: true });

  const refresh = useCallback(() => load().then(setData), [load]);

  useEffect(() => {
    load().then(setData);
  }, [load]);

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
    if (value.startsWith('deck:') && account) {
      const board = data.boards.find((b) => String(b.id) === value.slice('deck:'.length));
      return board ? <DeckBoardScreen account={account} board={board} /> : null;
    }
    return null;
  };

  return (
    <NavigationStack path={path} onPathChange={setPath}>
      <HomeScreen data={data} onRefresh={refresh} signOutLabel={signOutLabel} onSignOut={onSignOut} />
      {path.map((value) => (
        <NavigationDestination key={value} value={value}>
          {destination(value)}
        </NavigationDestination>
      ))}
    </NavigationStack>
  );
}

/** The account store loads every list (tasks included, in parallel); Deck boards alongside. */
async function fetchHome(store: AccountStore, account: NextcloudAccount): Promise<HomeData> {
  const [, boards] = await Promise.allSettled([store.refresh(), fetchBoards(account)]);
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
