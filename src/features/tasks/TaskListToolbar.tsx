import { Button, Menu, Toggle, Text, Image, Toolbar, ToolbarItem } from '@expo/ui/swift-ui';
import { accessibilityLabel, disabled, font } from '@expo/ui/swift-ui/modifiers';

import type { ControllerSnapshot } from '../../data/taskListController';
import { secondaryText } from '../../ui/theme';
import type { Sort } from './listLogic';
import type { Panel } from './ListPanel';

/** The bottom bar's sync line: loading, saving, read-only, or how many tasks are saved. */
export function syncStatus(snap: ControllerSnapshot): string {
  if (snap.loading) return 'Loading…';
  if (snap.pending > 0) {
    // Refused writes (and what waits on them) are not being sent: they wait on the user.
    const waiting = Math.min(snap.waiting ?? 0, snap.pending);
    const saving = snap.pending - waiting;
    if (!waiting) return `Saving ${saving}…`;
    return saving ? `Saving ${saving}… · ${waiting} not saved` : `${waiting} not saved`;
  }
  if (snap.readOnly) return 'Read-only';
  const count = Object.values(snap.ui.tasks).filter((t) => t.title.trim() !== '').length; // drafts don't count
  return `${count} ${count === 1 ? 'task' : 'tasks'} · saved`;
}

const sorts = { manual: 'Manual', due: 'Due Date', created: 'Creation Date', title: 'Title' } as const;
export const ages = ['All', 'Older than a Month', 'Older than 6 Months', 'Older than a Year'];
const buttons = [
  ['complete', 'Complete', 'checkmark.circle'],
  ['move', 'Move to List', 'folder'],
  ['date', 'Date', 'calendar'],
  ['tag', 'Tag', 'number'],
  ['delete', 'Delete', 'trash'],
] as const;

export function TaskListToolbar({
  sort,
  showCompleted,
  preferences,
  onRefresh,
  status,
  locked,
  savingSections,
  readOnly,
  selected,
  pendingMove,
  select,
  all,
  open,
  complete,
}: {
  sort: Sort;
  showCompleted: boolean;
  preferences: (sort: Sort, show: boolean) => void;
  onRefresh: () => void;
  status: string;
  locked: boolean;
  savingSections: boolean;
  readOnly: boolean;
  selected?: number;
  pendingMove?: boolean;
  select: (active: boolean) => void;
  all: () => void;
  open: (panel: Panel) => void;
  complete: () => void;
}) {
  if (selected !== undefined)
    return (
      <Toolbar.Content>
        <ToolbarItem placement="topBarTrailing">
          <Button
            label="Select All"
            testID="select-all"
            modifiers={[accessibilityLabel('Select All'), disabled(locked)]}
            onPress={all}
          />
        </ToolbarItem>
        <ToolbarItem placement="topBarTrailing">
          <Button
            label="Done"
            testID="selection-done"
            modifiers={[accessibilityLabel('Finish selection'), disabled(locked)]}
            onPress={() => select(false)}
          />
        </ToolbarItem>
        {buttons.map(([kind, label, icon]) => (
          <ToolbarItem key={kind} placement="bottomBar">
            <Button
              testID={'bulk-' + kind}
              modifiers={[
                accessibilityLabel(label),
                disabled(
                  !selected || locked || readOnly || (kind === 'move' && (!!pendingMove || savingSections)),
                ),
              ]}
              onPress={() => (kind === 'complete' ? complete() : open({ kind }))}
            >
              <Image systemName={icon} />
            </Button>
          </ToolbarItem>
        ))}
      </Toolbar.Content>
    );
  return (
    <Toolbar.Content>
      <ToolbarItem placement="topBarTrailing">
        <Menu
          label="More"
          systemImage="ellipsis"
          testID="more-menu"
          modifiers={[accessibilityLabel('More'), disabled(locked)]}
        >
          {!readOnly ? (
            <Button
              label="Show List Info"
              testID="list-info"
              systemImage="info.circle"
              modifiers={[accessibilityLabel('Show List Info')]}
              onPress={() => open({ kind: 'info' })}
            />
          ) : null}
          {!readOnly ? (
            <Button
              label="Select Reminders"
              testID="select-reminders"
              systemImage="list.bullet"
              modifiers={[accessibilityLabel('Select Reminders')]}
              onPress={() => select(true)}
            />
          ) : null}
          <Menu
            label="Sort By"
            testID="sort-by"
            systemImage="arrow.up.arrow.down"
            modifiers={[accessibilityLabel('Sort By')]}
          >
            {(Object.keys(sorts) as Sort[]).map((key) => (
              <Button
                key={key}
                label={sorts[key]}
                testID={'sort-' + key}
                systemImage={key === sort ? 'checkmark' : undefined}
                modifiers={[accessibilityLabel(sorts[key] + (key === sort ? ', selected' : ''))]}
                onPress={() => preferences(key, showCompleted)}
              />
            ))}
          </Menu>
          <Toggle
            label="Show Completed"
            testID="show-completed"
            isOn={showCompleted}
            onIsOnChange={(value) => preferences(sort, value)}
          />
          {!readOnly ? (
            <Menu
              label="Clear…"
              systemImage="trash"
              testID="clear-completed"
              modifiers={[accessibilityLabel('Clear completed reminders')]}
            >
              {ages.map((label, i) => (
                <Button
                  key={label}
                  label={label}
                  testID={'clear-' + i}
                  role="destructive"
                  modifiers={[accessibilityLabel(label)]}
                  onPress={() => open({ kind: 'clear', months: [0, 1, 6, 12][i] })}
                />
              ))}
            </Menu>
          ) : null}
          {!readOnly ? (
            <Button
              label="Add Section"
              testID="add-section"
              systemImage="plus"
              modifiers={[accessibilityLabel('Add Section'), disabled(savingSections)]}
              onPress={() => open({ kind: 'section' })}
            />
          ) : null}
          <Button
            label="Refresh"
            systemImage="arrow.clockwise"
            testID="refresh-list"
            modifiers={[accessibilityLabel('Refresh')]}
            onPress={onRefresh}
          />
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
