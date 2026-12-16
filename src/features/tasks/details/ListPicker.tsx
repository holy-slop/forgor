import { Button, HStack, Label, Menu, Section, Spacer, Text } from '@expo/ui/swift-ui';
import { accessibilityLabel, tint } from '@expo/ui/swift-ui/modifiers';

import type { TaskListInfo } from '../../../data/caldav';
import { DEFAULT_LIST_COLOR, rowChrome, rowHitShape } from '../../../ui/theme';

/**
 * The list a task belongs to: every list with its icon and colour. `onChange` gets the list URL;
 * choosing another list moves the task (and its subtasks) after Done. Read-only lists cannot be
 * a destination and are left out (except the task's current list).
 */
export function ListPicker({
  value,
  lists,
  onChange,
  accent,
}: {
  value: string;
  lists: readonly TaskListInfo[];
  onChange: (listUrl: string) => void;
  accent: string;
}) {
  const choices = lists.filter((l) => !l.readOnly || l.url === value);
  const selected = choices.find(l => l.url === value);
  return (
    <Section>
      <Menu modifiers={[...rowChrome(10), tint(accent)]} label={
        <HStack modifiers={[rowHitShape()]} testID="list-picker">
          <Text>List</Text><Spacer />
          <Label title={selected?.displayName ?? 'Choose'} systemImage={(selected?.icon || 'list.bullet') as never}
            color={selected?.color || DEFAULT_LIST_COLOR} />
        </HStack>
      }>
        {choices.map((l, index) => (
          <Button key={l.url} testID={`list-option-${index}`} onPress={() => onChange(l.url)}
            modifiers={[accessibilityLabel(l.displayName)]}>
            <Label title={l.displayName} systemImage={(l.icon || 'list.bullet') as never}
              color={l.color || DEFAULT_LIST_COLOR} />
          </Button>
        ))}
      </Menu>
    </Section>
  );
}
