import { Row, Text, TextButton } from '@expo/ui/jetpack-compose';
import { fillMaxWidth, height, semantics, testID } from '@expo/ui/jetpack-compose/modifiers';

import { systemBarsPadding, unspoken } from '../../../modules/forgor-compose';
import { BarButton } from '../../ui/components/BarButton';
import { CLEAR_AGES } from '../../ui/components/confirm';
import { Menu, MenuDivider, MenuItem, Submenu } from '../../ui/components/Menu';
import type { Sort } from './listLogic';
import { buttons, sorts, type ListToolbarProps } from './toolbarProps';

/** What a list screen has at the end of its top bar: search and the ⋮ menu, or Select All and Done while selecting. */
export function TaskListToolbar({
  sort, showCompleted, preferences, onRefresh, onSearch, locked, readOnly, selected, select, all, open,
}: ListToolbarProps) {
  if (selected !== undefined) {
    return (
      <>
        <TextButton onClick={all} enabled={!locked} modifiers={[testID('select-all')]}>
          <Text style={{ typography: 'labelLarge' }}>Select All</Text>
        </TextButton>
        <TextButton onClick={() => select(false)} enabled={!locked} modifiers={[testID('selection-done'), semantics({ contentDescription: 'Finish selection' })]}>
          <Text style={{ typography: 'labelLarge', fontWeight: 'bold' }} modifiers={[unspoken()]}>Done</Text>
        </TextButton>
      </>
    );
  }
  return (
    <>
      <BarButton icon="magnifyingglass" label="Search this list" testID="list-search" enabled={!locked} onPress={onSearch} />
      <Menu trigger={show => <BarButton icon="ellipsis" label="More" testID="more-menu" enabled={!locked} onPress={show} />}>
        {readOnly ? null : <MenuItem label="List Settings" testID="list-settings" icon="gearshape" onPress={() => open({ kind: 'info' })} />}
        {readOnly ? null : <MenuItem label="Select Reminders" testID="select-reminders" icon="checklist" onPress={() => select(true)} />}
        {readOnly ? null : <MenuDivider />}
        <Submenu label="Sort By" testID="sort-by" icon="arrow.up.arrow.down">
          {(Object.keys(sorts) as Sort[]).map(key => (
            <MenuItem key={key} label={sorts[key]} testID={'sort-' + key} selected={key === sort} onPress={() => preferences(key, showCompleted)} />
          ))}
        </Submenu>
        <MenuItem label="Show Completed" testID="show-completed" icon="checkmark.circle" selected={showCompleted}
          onPress={() => preferences(sort, !showCompleted)} />
        {readOnly ? null : (
          <Submenu label="Clear…" testID="clear-completed" accessibilityLabel="Clear completed reminders" icon="trash">
            {CLEAR_AGES.map(({ label, months }, i) => (
              <MenuItem key={label} label={label} testID={'clear-' + i} role="destructive" onPress={() => open({ kind: 'clear', months })} />
            ))}
          </Submenu>
        )}
        <MenuDivider />
        <MenuItem label="Refresh" testID="refresh-list" icon="arrow.clockwise" onPress={onRefresh} />
      </Menu>
    </>
  );
}

/** What can be done with the selected reminders, at the bottom of the screen. On iOS the toolbar has it. */
export function SelectionBar({ selected, locked, readOnly, open, complete }: Pick<ListToolbarProps, 'selected' | 'locked' | 'readOnly' | 'open' | 'complete'>) {
  return (
    <Row verticalAlignment="center" horizontalArrangement="spaceEvenly" modifiers={[fillMaxWidth(), systemBarsPadding({ bottom: true }), height(64)]}>
      {buttons.map(([kind, label, icon]) => (
        <BarButton key={kind} icon={icon} label={label} testID={'bulk-' + kind} enabled={!!selected && !locked && !readOnly}
          onPress={() => kind === 'complete' ? complete() : open({ kind })} />
      ))}
    </Row>
  );
}
