import { Button, HStack, Image, Section, Spacer, Text } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, foregroundStyle } from '@expo/ui/swift-ui/modifiers';

import { useFinishFields } from '../../../ui/details/sheetFields';
import { EMPTY_CIRCLE } from '../../../ui/leading';
import { SECONDARY, rowChrome, rowHitShape, secondaryText } from '../../../ui/theme';
import type { SubtaskListProps } from './fieldProps';
import { FieldText } from './FieldText';

/**
 * The task's subtasks (tap one to open its details) and an "Add Subtask" row. Subtasks typed here
 * are only listed (`pending`); they are created on Done. Opening a subtask adds what is left in the sheet's add fields.
 */
export function SubtaskList({
  subtasks,
  pending,
  onOpen,
  onAdd,
  accent,
}: SubtaskListProps) {
  const finish = useFinishFields();
  return (
    <Section title="Subtasks">
      {subtasks.map((child) => (
        <Button
          key={child.uid}
          testID={`subtask-${child.uid}`}
          onPress={() => { finish(); onOpen(child.uid); }}
          modifiers={[...rowChrome(10), buttonStyle('plain'), accessibilityLabel(`Open details of “${child.title}”`)]}>
          <HStack spacing={10} modifiers={[rowHitShape()]}>
            <Image
              systemName={child.completed ? 'largecircle.fill.circle' : 'circle'}
              size={18}
              color={child.completed ? accent : EMPTY_CIRCLE}
            />
            <Text modifiers={[foregroundStyle(child.completed ? SECONDARY : 'primary')]}>{child.title || ' '}</Text>
            <Spacer />
            <Image systemName="chevron.right" size={12} color="#8E8E93" />
          </HStack>
        </Button>
      ))}
      {pending.map((title, i) => (
        <HStack modifiers={rowChrome(10)} key={`${i}-${title}`} spacing={10}>
          <Image systemName="circle" size={18} color={EMPTY_CIRCLE} />
          <Text modifiers={[secondaryText]}>{title}</Text>
        </HStack>
      ))}
      <FieldText
        testID="subtask-input"
        label="Add subtask"
        placeholder="Add Subtask"
        clearOnSubmit
        onSubmitText={(text) => {
          if (text.trim()) onAdd(text.trim());
        }}
      />
    </Section>
  );
}
