import { Button, Menu, Toggle, Image, Toolbar, ToolbarItem } from '@expo/ui/swift-ui';
import { accessibilityLabel, disabled } from '@expo/ui/swift-ui/modifiers';

import { CLEAR_AGES } from '../../ui/components/confirm';
import type { Sort } from './listLogic';
import type { Panel } from './ListPanel';

const sorts = { manual: 'Manual', due: 'Due Date', created: 'Creation Date', title: 'Title' } as const;
/** The Clear Completed ages (SmartScreen still reads the labels here until it adopts `CLEAR_AGES`). */
export const ages = CLEAR_AGES.map((a) => a.label);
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
  onSearch,
  locked,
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
  /** Opens the bottom search field for this list. */
  onSearch: () => void;
  locked: boolean;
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
                disabled(!selected || locked || readOnly || (kind === 'move' && !!pendingMove)),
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
        <Button
          label="Search"
          systemImage="magnifyingglass"
          testID="list-search"
          modifiers={[accessibilityLabel('Search this list'), disabled(locked)]}
          onPress={onSearch}
        />
      </ToolbarItem>
      <ToolbarItem placement="topBarTrailing">
        <Menu
          label="More"
          systemImage="ellipsis"
          testID="more-menu"
          modifiers={[accessibilityLabel('More'), disabled(locked)]}
        >
          {!readOnly ? (
            <Button
              label="List Settings"
              testID="list-settings"
              systemImage="gearshape"
              modifiers={[accessibilityLabel('List Settings')]}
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
              {CLEAR_AGES.map(({ label, months }, i) => (
                <Button
                  key={label}
                  label={label}
                  testID={'clear-' + i}
                  role="destructive"
                  modifiers={[accessibilityLabel(label)]}
                  onPress={() => open({ kind: 'clear', months })}
                />
              ))}
            </Menu>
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
    </Toolbar.Content>
  );
}
