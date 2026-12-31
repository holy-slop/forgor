import { AnimatedVisibility, Box, EnterTransition, ExitTransition, Host } from '@expo/ui/jetpack-compose';
import { background, fillMaxSize, tween } from '@expo/ui/jetpack-compose/modifiers';
import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { StatusBar, useColorScheme } from 'react-native';

import { endFocusBelow, Held } from '../modules/forgor-compose';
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
import { NavigationContext } from './ui/navigation';
import { SEED_COLOR, useColors } from './ui/theme';
import { useBack } from './ui/useBack';
import { WorkspaceContext } from './ui/WorkspaceContext';
import { log, useDevice, useTaskListRoute } from './useDevice';
import { PHONE_ACCOUNT, useWorkspaceLaunch } from './useWorkspaceLaunch';

export type { AccountPlatform, DeviceStorage };

/** The app on Android; see iOS's `Root` for how it launches. Everything is Compose in one `Host`. */
export function Root({ device, clearLegacy, account = PHONE_ACCOUNT }: RootProps) {
  const { workspace, launch, failed, retry } = useWorkspaceLaunch({ device, clearLegacy });
  const dark = useColorScheme() === 'dark';
  return (
    <>
    {/* The system leaves the clock and icons white on a light screen too. */}
    <StatusBar barStyle={dark ? 'light-content' : 'dark-content'} />
    <Host style={{ flex: 1 }} seedColor={SEED_COLOR}>
      <Backdrop>
        {workspace ? (
          <WorkspaceContext.Provider value={workspace}>
            <Device key={launch} workspace={workspace} account={account} />
          </WorkspaceContext.Provider>
        ) : failed ? (
          <EmptyState fill symbol="exclamationmark.triangle" title="Couldn’t Open Your Lists"
            message={`Forgor couldn’t read what it keeps on this ${DEVICE_NOUN}.`}
            action={{ label: 'Try Again', testID: 'retry-launch', onPress: retry }} />
        ) : (
          <LoadingState fill />
        )}
      </Backdrop>
    </Host>
    </>
  );
}

/** The screens' own colour behind everything, so that nothing else shows through while one opens or loads. */
function Backdrop({ children }: { children: ReactNode }) {
  const { surface } = useColors();
  return <Box modifiers={[fillMaxSize(), background(surface)]}>{children}</Box>;
}

/** A list that was not there when its route opened shows Home again. */
function TaskListRoute({ id, session, services, deletion, leave }: {
  id: string; session: ListSource | undefined; services: HomeServices; deletion: ListDeletion; leave: (id: string) => void;
}) {
  const { account, meta, sync } = services;
  const { opened, source, deleteList, save } = useTaskListRoute({ id, session, services, deletion });
  useLayoutEffect(() => { if (!source) leave(id); }, [source, leave, id]);
  if (!source) return null;
  return (
    <TaskListScreen source={source} account={account} meta={meta} saveList={save} sync={sync?.run}
      title={opened?.name ?? ''} color={opened?.color} deleteList={deleteList} onDeleted={() => leave(id)} />
  );
}

const OPEN_MS = 250;
const CLOSE_MS = 200;
/** A screen comes in from a little to the right and leaves the same way, fading, as Android's own do. */
const ENTER = EnterTransition.slideInHorizontally({ initialOffsetX: 0.12, animationSpec: tween({ durationMillis: OPEN_MS }) })
  .plus(EnterTransition.fadeIn({ animationSpec: tween({ durationMillis: OPEN_MS }) }));
const EXIT = ExitTransition.slideOutHorizontally({ targetOffsetX: 0.12, animationSpec: tween({ durationMillis: CLOSE_MS }) })
  .plus(ExitTransition.fadeOut({ animationSpec: tween({ durationMillis: CLOSE_MS }) }));

/**
 * The open screen over Home, which stays mounted. A closed one stays, as it was last, until it has slid
 * out; opening a route again starts a new screen.
 */
function OpenRoute({ value, children }: { value: string | undefined; children(value: string): ReactNode }) {
  const [shown, setShown] = useState<{ id: number; value?: string; open: boolean }>({ id: 0, open: false });
  const { id, open } = shown;
  if (value !== undefined && (!open || shown.value !== value)) setShown({ id: id + 1, value, open: true });
  if (value === undefined && open) setShown({ ...shown, open: false });
  useEffect(() => {
    if (open) return;
    const timer = setTimeout(() => setShown(now => now.id === id && !now.open ? { id, open: false } : now), CLOSE_MS + 50);
    return () => clearTimeout(timer);
  }, [open, id]);
  return (
    <AnimatedVisibility visible={open} enterTransition={ENTER} exitTransition={EXIT}>
      {shown.value !== undefined ? (
        <Held key={id} live={open}><Box modifiers={[endFocusBelow(), fillMaxSize()]}>{children(shown.value)}</Box></Held>
      ) : null}
    </AnimatedVisibility>
  );
}

/** Back closes the open screen. A component before it, so that whatever is open in the screen comes first. */
function RouteBack({ enabled, onBack }: { enabled: boolean; onBack(): void }) {
  useBack(enabled, onBack);
  return null;
}

/**
 * Home -> (task list | smart results | board); boards and smart results open a card in one details
 * sheet, and Sync Issues shows over every screen (see iOS's `Root`).
 */
function Device({ workspace, account }: { workspace: Workspace; account: AccountPlatform }) {
  const {
    home, sync, nextcloud, faults, prompt, issues, taskTitle, labels, deletion, path, setPath, navigate, leaveList,
    deleteBoard, openCard, cardSession, openCardSheet, openCardFrom, closeCard,
  } = useDevice(workspace, account);
  const [goBack] = useState(() => () => setPath(current => current.slice(0, -1)));

  const destination = (value: string) => {
    if (value.startsWith('tasks:')) {
      const id = value.slice('tasks:'.length);
      return <TaskListRoute id={id} session={workspace.existingListSession(id)} services={home} deletion={deletion} leave={leaveList} />;
    }
    if (value.startsWith('deck:')) {
      const id = value.slice('deck:'.length);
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
    <NavigationContext.Provider value={goBack}>
      <HomeScreen services={home} navigate={navigate} active={!path.length} issues={issues} nextcloud={nextcloud} faults={faults}
        log={log} />
      <RouteBack enabled={path.length > 0} onBack={goBack} />
      <OpenRoute value={path.at(-1)}>{destination}</OpenRoute>
      {openCard && cardSession ? (
        <CardDetailsSheet session={cardSession} cardId={openCard.cardId} onClose={closeCard} meta={workspace.meta} />
      ) : null}
      <SyncIssuesSheet center={workspace.conflicts} storage={workspace} isPresented={prompt.shown} onClose={prompt.close}
        taskTitle={taskTitle} />
    </NavigationContext.Provider>
    </ListDeletionContext.Provider>
    </TagColorContext.Provider>
  );
}
