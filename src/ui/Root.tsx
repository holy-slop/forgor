import { Host, NavigationDestination, NavigationStack, ProgressView } from '@expo/ui/swift-ui';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { authHeader, redact, type NextcloudAccount } from '../data/account';
import { NextcloudCalDav, type TodoStore } from '../data/caldav';
import { TEST_LIST_SLUG } from '../data/config';
import { fetchBoards } from '../data/deck';
import { createDemoStore, DEMO_LIST } from '../data/demo';
import { revokeAppPassword } from '../data/loginFlow';
import { TaskListController } from '../data/taskListController';
import { forgetAccount, loadStoredAccount, storeAccount } from '../platform/accountStorage';
import { EditorSpikeRoute } from '../spikes/r1-editor/EditorSpikeScreen';
import { DeckBoardScreen } from './DeckBoardScreen';
import { HomeScreen, type HomeData } from './HomeScreen';
import { LoginScreen } from './LoginScreen';
import { TaskListScreen } from './TaskListScreen';

type Session = { kind: 'nextcloud'; account: NextcloudAccount } | { kind: 'demo' };

/** Signed out -> Login Flow v2 (or demo); signed in -> lists -> (task list | Deck board). */
export function Root() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);

  useEffect(() => {
    loadStoredAccount()
      .then((account) => setSession(account ? { kind: 'nextcloud', account } : null))
      .catch(() => setSession(null));
  }, []);

  const signIn = useCallback(async (account: NextcloudAccount) => {
    await storeAccount(account);
    setSession({ kind: 'nextcloud', account });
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
        <ProgressView />
      ) : session === null ? (
        <LoginScreen onSignedIn={signIn} onDemo={() => setSession({ kind: 'demo' })} />
      ) : session.kind === 'demo' ? (
        <Demo onLeave={signOut} />
      ) : (
        <Nextcloud key={session.account.appPassword} account={session.account} onSignOut={signOut} />
      )}
    </Host>
  );
}

function Nextcloud({ account, onSignOut }: { account: NextcloudAccount; onSignOut: () => void }) {
  const dav = useMemo(() => new NextcloudCalDav(account, TEST_LIST_SLUG), [account]);
  const load = useCallback(() => fetchHome(dav, account), [dav, account]);
  return <SignedIn store={dav} load={load} account={account} signOutLabel="Sign out" onSignOut={onSignOut} />;
}

function Demo({ onLeave }: { onLeave: () => void }) {
  // A fresh store per demo session: leaving the demo throws every change away.
  const store = useMemo(() => createDemoStore(), []);
  const load = useCallback(
    async (): Promise<HomeData> => ({
      lists: [DEMO_LIST],
      boards: [],
      deckError: 'Sign in to see your Deck boards.',
      loading: false,
    }),
    []
  );
  return <SignedIn store={store} load={load} signOutLabel="Leave demo" onSignOut={onLeave} />;
}

function SignedIn({
  store,
  load,
  account,
  signOutLabel,
  onSignOut,
}: {
  store: TodoStore;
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
    // R1 spike (throwaway branch): rich-text editor prototype, demo mode only.
    if (value.startsWith('r1:') && !account) return <EditorSpikeRoute value={value} />;
    if (value.startsWith('tasks:')) {
      const url = value.slice('tasks:'.length);
      const info = data.lists.find((l) => l.url === url);
      if (!info) return null;
      return (
        <TaskListScreen
          controller={controllerFor(store, url, info.writable)}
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
      <HomeScreen
        data={data}
        onRefresh={refresh}
        signOutLabel={signOutLabel}
        onSignOut={onSignOut}
        showSpikes={!account}
      />
      {path.map((value) => (
        <NavigationDestination key={value} value={value}>
          {destination(value)}
        </NavigationDestination>
      ))}
    </NavigationStack>
  );
}

async function fetchHome(dav: NextcloudCalDav, account: NextcloudAccount): Promise<HomeData> {
  const [lists, boards] = await Promise.allSettled([dav.listTaskLists(), fetchBoards(account)]);
  const message = (r: PromiseRejectedResult) =>
    redact(r.reason instanceof Error ? r.reason.message : String(r.reason), account);
  return {
    lists:
      lists.status === 'fulfilled'
        ? [...lists.value].sort(
            (a, b) => Number(b.writable) - Number(a.writable) || a.displayName.localeCompare(b.displayName)
          )
        : [],
    listsError: lists.status === 'rejected' ? message(lists) : undefined,
    boards: boards.status === 'fulfilled' ? boards.value : [],
    deckError: boards.status === 'rejected' ? message(boards) : undefined,
    loading: false,
  };
}

/** One controller per list for the lifetime of the store (keeps state across pushes). */
const controllers = new WeakMap<TodoStore, Map<string, TaskListController>>();

function controllerFor(store: TodoStore, url: string, writable: boolean): TaskListController {
  let byUrl = controllers.get(store);
  if (!byUrl) {
    byUrl = new Map();
    controllers.set(store, byUrl);
  }
  let controller = byUrl.get(url);
  if (!controller) {
    controller = new TaskListController(store, url, { readOnly: !writable });
    byUrl.set(url, controller);
  }
  return controller;
}
