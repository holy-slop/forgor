import { Button, HStack, Image, Section, Spacer, Text } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, foregroundStyle } from '@expo/ui/swift-ui/modifiers';
import { useLayoutEffect, useState } from 'react';

import { EntryField } from '../../../../modules/native-drag';
import { useFinishFields } from '../../../ui/details/sheetFields';
import { useEntryField } from '../../../ui/details/useEntryField';
import { EMPTY_CIRCLE } from '../../../ui/leading';
import { SECONDARY, rowChrome, rowHitShape, secondaryText } from '../../../ui/theme';
import type { SubtaskListProps } from './fieldProps';

/**
 * The task's subtasks (tap one to open its details) and an "Add Subtask" row. Subtasks typed here
 * are only listed (`pending`); they are created on Done, and so is the text still in the field (`typed`).
 * Opening a subtask adds what is left in Add Tag; the text in this field is still there afterwards.
 */
export function SubtaskList({
  subtasks,
  pending,
  typed = '',
  onOpen,
  onAdd,
  onType,
  accent,
}: SubtaskListProps) {
  const finish = useFinishFields();
  // The native field reads it once, so it needn't follow every edit.
  const [initialText] = useState(typed);
  const { field, clear, text, onSubmit, onChangeText } = useEntryField({
    initial: initialText, add: onAdd, change: typing => onType?.(typing),
  });
  // Return empties the field itself, and a late clear() would take what was typed since. So only text
  // that Done added, when its move then failed, is cleared here.
  useLayoutEffect(() => {
    if (!typed && text()) clear();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the draft's text changes
  }, [typed]);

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
      <EntryField
        ref={field}
        testID="subtask-input"
        label="Add subtask"
        placeholder="Add Subtask"
        entries={pending.length}
        initialText={initialText}
        onSubmit={onSubmit}
        onChangeText={onChangeText}
        modifiers={rowChrome(10)}
      />
    </Section>
  );
}
