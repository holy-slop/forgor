import { FormSection } from '../../../ui/components/Form';
import { MenuItem } from '../../../ui/components/Menu';
import { PickerRow } from '../../../ui/details/PickerRow';
import { DEFAULT_LIST_COLOR } from '../../../ui/theme';
import type { ListPickerProps } from './fieldProps';

/**
 * The list a task belongs to, as the List row at the bottom of the sheet: every list with its icon and
 * colour. `onChange` gets the list id; choosing another list moves the task (and its subtasks) after Done.
 * Read-only lists cannot be a destination and are left out (except the task's current list).
 */
export function ListPicker({ value, lists, onChange }: ListPickerProps) {
  const choices = lists.filter(l => !l.readOnly || l.id === value);
  const selected = choices.find(l => l.id === value);
  return (
    <FormSection>
      <PickerRow label="List" value={selected?.name ?? 'Choose'} icon={selected?.icon || 'list.bullet'}
        color={selected?.color || DEFAULT_LIST_COLOR} testID="list-picker">
        {choices.map((l, index) => (
          <MenuItem key={l.id} testID={`list-option-${index}`} label={l.name} icon={l.icon || 'list.bullet'}
            iconColor={l.color || DEFAULT_LIST_COLOR} selected={l.id === value} onPress={() => onChange(l.id)} />
        ))}
      </PickerRow>
    </FormSection>
  );
}
