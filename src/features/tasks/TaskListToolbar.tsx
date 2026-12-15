import { Button, Menu, Text, Toggle, Toolbar, ToolbarItem } from '@expo/ui/swift-ui';
import { font } from '@expo/ui/swift-ui/modifiers';

import type { ControllerSnapshot } from '../../data/taskListController';
import { secondaryText } from '../../ui/theme';

/** The bottom bar's sync line: loading, saving, read-only, or how many tasks are saved. */
export function syncStatus(snap: ControllerSnapshot): string {
  if (snap.loading) return 'Loading…';
  if (snap.pending > 0) return `Saving ${snap.pending}…`;
  if (snap.readOnly) return 'Read-only';
  const count = Object.values(snap.ui.tasks).filter((t) => t.title.trim() !== '').length; // drafts don't count
  return `${count} tasks · saved`;
}

/** The list's bar items (a `Toolbar.Content`): the More menu and the sync line at the bottom. */
export function TaskListToolbar({
  showCompleted,
  onShowCompletedChange,
  onRefresh,
  status,
}: {
  showCompleted: boolean;
  onShowCompletedChange: (value: boolean) => void;
  onRefresh: () => void;
  status: string;
}) {
  return (
    <Toolbar.Content>
      <ToolbarItem placement="topBarTrailing">
        <Menu label="More" systemImage="ellipsis" testID="more-menu">
          <Toggle
            label="Show Completed"
            systemImage="checkmark.circle"
            isOn={showCompleted}
            onIsOnChange={onShowCompletedChange}
          />
          <Button label="Refresh" systemImage="arrow.clockwise" onPress={onRefresh} />
        </Menu>
      </ToolbarItem>
      <ToolbarItem placement="bottomBar">
        <Text testID="sync-status" modifiers={[font({ size: 13 }), secondaryText]}>
          {status}
        </Text>
      </ToolbarItem>
    </Toolbar.Content>
  );
}
