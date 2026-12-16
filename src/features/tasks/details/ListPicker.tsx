import { Label, Picker, Section } from '@expo/ui/swift-ui';
import { accessibilityLabel, pickerStyle, tag, tint } from '@expo/ui/swift-ui/modifiers';

import type { TaskListInfo } from '../../../data/caldav';
import { DEFAULT_LIST_COLOR } from '../../../ui/theme';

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
  return (
    <Section>
      <Picker
        testID="list-picker"
        label="List"
        selection={value}
        onSelectionChange={(url: string) => onChange(url)}
        modifiers={[pickerStyle('menu'), tint(accent), accessibilityLabel('List')]}>
        {choices.map((l) => (
          <Label
            key={l.url}
            title={l.displayName}
            systemImage={(l.icon || 'list.bullet') as never}
            color={l.color || DEFAULT_LIST_COLOR}
            modifiers={[tag(l.url)]}
          />
        ))}
      </Picker>
    </Section>
  );
}
