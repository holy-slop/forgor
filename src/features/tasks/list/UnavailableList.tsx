import { Button, List, Text, Toolbar, VStack, ZStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, listStyle, navigationTitle, toolbarTitleDisplayMode } from '@expo/ui/swift-ui/modifiers';
import type { TaskListController } from '../../../data/taskListController';
import { ListHeading } from '../../../ui/components/ListHeading';
import { EmptyState } from '../../../ui/components/States';
import { rowChrome } from '../../../ui/theme';
import type { HomeServices } from '../../home/useHome';
import { TaskDetailsSheet, type DetailsTarget } from '../details/TaskDetailsSheet';
import { LIST_UNAVAILABLE } from '../listLogic';
import { KeptRows } from './KeptRows';

/** W8g I1: the screen of a list that left the browseable inventory (until the user goes back). */
export function UnavailableList({
  controller,
  services,
  name,
  accent,
  titleInBar,
  onGeometry,
  blocked,
  details,
  onCloseDetails,
}: {
  controller: TaskListController;
  services: HomeServices;
  name: string;
  accent: string;
  titleInBar: boolean;
  onGeometry: (frame: { y: number; height: number }) => void;
  /** Unsaved changes the list can no longer take, per account. */
  blocked: readonly { pending: number }[];
  details: DetailsTarget | null;
  onCloseDetails: () => void;
}) {
  const { store } = services;
  const url = controller.listUrl;
  return (
    <Toolbar modifiers={[navigationTitle(titleInBar ? name : ''), toolbarTitleDisplayMode('inline')]}>
      <ZStack>
        <List testID="task-list" modifiers={[listStyle('plain')]}>
          <ListHeading title={name} color={accent} onGeometry={onGeometry} />
          <EmptyState symbol="exclamationmark.triangle" title="List Unavailable" message={LIST_UNAVAILABLE} />
          {blocked.map(({ pending }) => (
            // The F3 notice: unsaved work is never hidden.
            <VStack key="blocked" alignment="leading" spacing={6} modifiers={rowChrome(10)}>
              <Text testID="unavailable-pending">
                {`${pending} change${pending === 1 ? '' : 's'} to this list can't be saved.`}
              </Text>
              <Button
                label="Discard All"
                role="destructive"
                testID="discard-blocked"
                modifiers={[accessibilityLabel(`Discard ${pending} unsaved change${pending === 1 ? '' : 's'}`)]}
                onPress={() => store.discardBlocked(url)}
              />
            </VStack>
          ))}
          <KeptRows controller={controller} />
        </List>
        {/* An open details sheet closes itself (the list it would save to is gone). */}
        <TaskDetailsSheet env={services} target={details} onClose={onCloseDetails} />
      </ZStack>
    </Toolbar>
  );
}
