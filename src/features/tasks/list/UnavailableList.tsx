import { List, Text, Toolbar, ZStack } from '@expo/ui/swift-ui';
import { useSyncExternalStore } from 'react';
import { listStyle, navigationTitle, toolbarTitleDisplayMode } from '@expo/ui/swift-ui/modifiers';
import type { TaskListController } from '../../../data/taskListController';
import { ListHeading } from '../../../ui/components/ListHeading';
import { EmptyState } from '../../../ui/components/States';
import { rowChrome } from '../../../ui/theme';
import type { HomeServices } from '../../home/useHome';
import { TaskDetailsSheet, type DetailsTarget } from '../details/TaskDetailsSheet';
import { LIST_UNAVAILABLE } from '../listLogic';
import { KeptRows } from './KeptRows';

/**
 * W8g I1: the screen of a list that left the browseable inventory (until the user goes back). Its
 * unsent changes are counted here (F3: unsaved work is never hidden) and wait in the list's
 * conflict (Recreate List or Discard); kept titles show here with Copy and Discard.
 */
export function UnavailableList({
  controller,
  services,
  name,
  accent,
  titleInBar,
  onGeometry,
  details,
  onCloseDetails,
}: {
  controller: TaskListController;
  services: HomeServices;
  name: string;
  accent: string;
  titleInBar: boolean;
  onGeometry: (frame: { y: number; height: number }) => void;
  details: DetailsTarget | null;
  onCloseDetails: () => void;
}) {
  const { pending } = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  return (
    <Toolbar modifiers={[navigationTitle(titleInBar ? name : ''), toolbarTitleDisplayMode('inline')]}>
      <ZStack>
        <List testID="task-list" modifiers={[listStyle('plain')]}>
          <ListHeading title={name} color={accent} onGeometry={onGeometry} />
          <EmptyState symbol="exclamationmark.triangle" title="List Unavailable" message={LIST_UNAVAILABLE} />
          {pending ? (
            <Text testID="unavailable-pending" modifiers={rowChrome(10)}>
              {`${pending} change${pending === 1 ? '' : 's'} to this list can't be saved.`}
            </Text>
          ) : null}
          <KeptRows controller={controller} />
        </List>
        {/* An open details sheet closes itself (the list it would save to is gone). */}
        <TaskDetailsSheet env={services} target={details} onClose={onCloseDetails} />
      </ZStack>
    </Toolbar>
  );
}
