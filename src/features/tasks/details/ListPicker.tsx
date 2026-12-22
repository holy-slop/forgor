import { Button, Label, Section } from '@expo/ui/swift-ui';
import { accessibilityLabel } from '@expo/ui/swift-ui/modifiers';

import type { TaskListInfo } from '../../../data/caldav';
import { PickerRow } from '../../../ui/details/PickerRow';
import { DEFAULT_LIST_COLOR } from '../../../ui/theme';

/**
 * The list a task belongs to, as the Reminders-style List row at the bottom of the sheet: every
 * list with its icon and colour. `onChange` gets the list URL; choosing another list moves the
 * task (and its subtasks) after Done. Read-only lists cannot be a destination and are left out
 * (except the task's current list).
 */
export function ListPicker({
  value,
  lists,
  onChange,
}: {
  value: string;
  lists: readonly TaskListInfo[];
  onChange: (listUrl: string) => void;
}) {
  const choices = lists.filter((l) => !l.readOnly || l.url === value);
  const selected = choices.find(l => l.url === value);
  return (
    <Section>
      <PickerRow label="List" value={selected?.displayName ?? 'Choose'} icon={selected?.icon || 'list.bullet'}
        color={selected?.color || DEFAULT_LIST_COLOR} testID="list-picker">
        {choices.map((l, index) => (
          <Button key={l.url} testID={`list-option-${index}`} onPress={() => onChange(l.url)}
            modifiers={[accessibilityLabel(l.displayName)]}>
            <Label title={l.displayName} systemImage={(l.icon || 'list.bullet') as never}
              color={l.color || DEFAULT_LIST_COLOR} />
          </Button>
        ))}
      </PickerRow>
    </Section>
  );
}
