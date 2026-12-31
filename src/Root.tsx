import { Host, NavigationDestination, NavigationStack, ZStack } from '@expo/ui/swift-ui';

import { DEVICE_NOUN } from './data/deviceName';
import type { Workspace } from './data/workspace';
import { SyncIssuesSheet } from './features/conflicts/SyncIssuesSheet';
import { CardDetailsSheet } from './features/deck/CardDetailsSheet';
import { DeckBoardScreen } from './features/deck/DeckBoardScreen';
import { HomeScreen } from './features/home/HomeScreen';
import { ListDeletionContext, type ListDeletion } from './features/home/listDeletion';
import type { HomeServices } from './features/home/useHome';
import { actOnCard } from './features/smart/card';
import { SmartScreen } from './features/smart/SmartScreen';
import type { ListSource } from './features/sources';
import { TaskListScreen } from './features/tasks/TaskListScreen';
import type { AccountPlatform, DeviceStorage, RootProps } from './rootProps';
import { TagColorContext } from './ui/TagColorContext';
import { EmptyState, LoadingState } from './ui/components/States';
import { WorkspaceContext } from './ui/WorkspaceContext';
import { log, useDevice, useTaskListRoute } from './useDevice';
import { PHONE_ACCOUNT, useWorkspaceLaunch } from './useWorkspaceLaunch';

export type { AccountPlatform, DeviceStorage };

/**
 * The app: launches straight into Home on the device's own store, no account needed. At launch the data
 * of earlier versions goes (`removeLegacyData`, nothing is imported), then the workspace loads every
 * saved row and the device metadata before Home's first render; it never waits for a backend. The
 * workspace hears the device's network, and the app coming back to the foreground asks it for a
 * pass. Once Home has rendered, the stored account (or the demo server, if it was connected)
 * connects (`AccountConnection.restore`). `device`, `clearLegacy` and `account` are test seams.
 */
export function Root({ device, clearLegacy, account = PHONE_ACCOUNT }: RootProps) {
  const { workspace, launch, failed, retry } = useWorkspaceLaunch({ device, clearLegacy });
  return (
    <Host style={{ flex: 1 }}>
      {workspace ? (
        <WorkspaceContext.Provider value={workspace}>
          <Device key={launch} workspace={workspace} account={account} />
        </WorkspaceContext.Provider>
      ) : failed ? (
        <EmptyState symbol="exclamationmark.triangle" title="Couldn’t Open Your Lists"
          message={`Forgor couldn’t read what it keeps on this ${DEVICE_NOUN}.`}
          action={{ label: 'Try Again', testID: 'retry-launch', onPress: retry }} />
      ) : (
        <LoadingState />
      )}
    </Host>
  );
}

/** A list that was not there when its route opened renders nothing. */
function TaskListRoute({ id, session, services, deletion, leave }: {
  id: string; session: ListSource | undefined; services: HomeServices; deletion: ListDeletion; leave: (id: string) => void;
}) {
  const { account, meta, sync } = services;
  const { opened, source, deleteList, save } = useTaskListRoute({ id, session, services, deletion });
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
 * Home's Resolve Issues (N).
 */
function Device({ workspace, account }: { workspace: Workspace; account: AccountPlatform }) {
  const {
    home, sync, nextcloud, faults, prompt, issues, taskTitle, labels, deletion, path, setPath, navigate, leaveList,
    deleteBoard, openCard, cardSession, openCardSheet, openCardFrom, closeCard,
  } = useDevice(workspace, account);

  const destination = (value: string) => {
    if (value.startsWith('tasks:')) {
      const id = value.slice('tasks:'.length);
      return <TaskListRoute key={id} id={id} session={workspace.existingListSession(id)} services={home}
        deletion={deletion} leave={leaveList} />;
    }
    if (value.startsWith('deck:')) {
      const id = value.slice('deck:'.length);
      // A deleted board's route renders nothing while it closes (a session would outlive the board).
      const session = workspace.existingBoardSession(id) ?? workspace.goneBoardSession(id);
      if (!session) return null;
      return <DeckBoardScreen session={session} meta={workspace.meta} onOpen={openCardSheet} sync={sync}
        deleteBoard={() => deleteBoard(id)} active={path.at(-1) === value && !openCard} />;
    }
    const openHere = openCardFrom(value);
    return <SmartScreen services={home} route={value} active={path.at(-1) === value}
      close={() => setPath(current => current.at(-1) === value ? [] : current)}
      deck={{ session: home.boards.session, open: openHere }}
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
          onClose={closeCard} meta={workspace.meta} />
      ) : null}
      <SyncIssuesSheet center={workspace.conflicts} storage={workspace} isPresented={prompt.shown} onClose={prompt.close}
        taskTitle={taskTitle} />
    </ZStack>
    </ListDeletionContext.Provider>
    </TagColorContext.Provider>
  );
}
