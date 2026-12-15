import { Host, NavigationDestination, NavigationStack, ProgressView } from '@expo/ui/swift-ui';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { authHeader, redact, type NextcloudAccount } from '../data/account';
import { NextcloudCalDav } from '../data/caldav';
import { TEST_LIST_SLUG } from '../data/config';
import { fetchBoards } from '../data/deck';
import { revokeAppPassword } from '../data/loginFlow';
import { TaskListController } from '../data/taskListController';
import { forgetAccount, loadStoredAccount, storeAccount } from '../platform/accountStorage';
import { DeckBoardScreen } from './DeckBoardScreen';
import { HomeScreen, type HomeData } from './HomeScreen';
import { LoginScreen } from './LoginScreen';
import { TaskListScreen } from './TaskListScreen';

/** Signed out -> Login Flow v2; signed in -> lists -> (task list | Deck board). */
export function Root() {
  const [account, setAccount] = useState<NextcloudAccount | null | undefined>(undefined);

  useEffect(() => {
    loadStoredAccount()
      .then(setAccount)
      .catch(() => setAccount(null));
  }, []);

  const signIn = useCallback(async (a: NextcloudAccount) => {
    await storeAccount(a);
    setAccount(a);
  }, []);

  const signOut = useCallback(async () => {
    if (account) await revokeAppPassword(account, authHeader(account)).catch(() => {});
    await forgetAccount();
    setAccount(null);
  }, [account]);

  return (
    <Host style={{ flex: 1 }}>
      {account === undefined ? (
        <ProgressView />
      ) : account === null ? (
        <LoginScreen onSignedIn={signIn} />
      ) : (
        <SignedIn key={account.appPassword} account={account} onSignOut={signOut} />
      )}
    </Host>
  );
}

function SignedIn({ account, onSignOut }: { account: NextcloudAccount; onSignOut: () => void }) {
  const dav = useMemo(() => new NextcloudCalDav(account, TEST_LIST_SLUG), [account]);
  const [path, setPath] = useState<string[]>([]);
  const [data, setData] = useState<HomeData>({ lists: [], boards: [], loading: true });

  const load = useCallback(() => fetchHome(dav, account).then(setData), [dav, account]);

  useEffect(() => {
    fetchHome(dav, account).then(setData);
  }, [dav, account]);

  const destination = (value: string) => {
    if (value.startsWith('tasks:')) {
      const url = value.slice('tasks:'.length);
      const info = data.lists.find((l) => l.url === url);
      if (!info) return null;
      return <TaskListScreen controller={controllerFor(dav, url, info.writable)} title={info.displayName} />;
    }
    if (value.startsWith('deck:')) {
      const board = data.boards.find((b) => String(b.id) === value.slice('deck:'.length));
      return board ? <DeckBoardScreen account={account} board={board} /> : null;
    }
    return null;
  };

  return (
    <NavigationStack path={path} onPathChange={setPath}>
      <HomeScreen data={data} onRefresh={load} onSignOut={onSignOut} />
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

/** One controller per list for the lifetime of the signed-in client (keeps state across pushes). */
const controllers = new WeakMap<NextcloudCalDav, Map<string, TaskListController>>();

function controllerFor(dav: NextcloudCalDav, url: string, writable: boolean): TaskListController {
  let byUrl = controllers.get(dav);
  if (!byUrl) {
    byUrl = new Map();
    controllers.set(dav, byUrl);
  }
  let controller = byUrl.get(url);
  if (!controller) {
    controller = new TaskListController(dav, url, { readOnly: !writable });
    byUrl.set(url, controller);
  }
  return controller;
}
