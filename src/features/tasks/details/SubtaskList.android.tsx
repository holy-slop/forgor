import { Column } from '@expo/ui/jetpack-compose';

import { FormRow, FormSection } from '../../../ui/components/Form';
import { Glyph } from '../../../ui/components/Glyph';
import { useFinishFields } from '../../../ui/details/sheetFields';
import { useColors } from '../../../ui/theme';
import type { SubtaskListProps } from './fieldProps';
import { FieldText } from './FieldText';

/**
 * The task's subtasks (tap one to open its details) and an "Add Subtask" row. Subtasks typed here are only
 * listed (`pending`); they are created on Done. Opening a subtask adds what is left in the sheet's add fields.
 */
export function SubtaskList({ subtasks, pending, onOpen, onAdd, accent }: SubtaskListProps) {
  const { onSurfaceVariant, outline } = useColors();
  const finish = useFinishFields();
  return (
    <FormSection title="Subtasks">
      {/* One child however many there are: a field that changes its place among its siblings loses the focus. */}
      <Column>
        {subtasks.map(({ uid, title, completed }) => (
          <FormRow key={uid} testID={`subtask-${uid}`} label={title || ' '} labelColor={completed ? onSurfaceVariant : undefined}
            accessibilityLabel={`Open details of “${title}”`} accessibilityState={completed ? 'Completed' : 'Not completed'}
            onPress={() => { finish(); onOpen(uid); }}
            leading={<Glyph name={completed ? 'largecircle.fill.circle' : 'circle'} tint={completed ? accent : outline} />}
            trailing={<Glyph name="chevron.right" size={18} tint={onSurfaceVariant} />} />
        ))}
        {pending.map((title, i) => (
          <FormRow key={`${i}-${title}`} label={title} labelColor={onSurfaceVariant} leading={<Glyph name="circle" tint={outline} />} />
        ))}
      </Column>
      <FieldText testID="subtask-input" label="Add subtask" placeholder="Add Subtask" clearOnSubmit
        onSubmitText={text => { if (text.trim()) onAdd(text.trim()); }} />
    </FormSection>
  );
}
