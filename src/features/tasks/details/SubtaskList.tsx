import { Button, HStack, Image, Section, Spacer, Text } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, foregroundStyle } from '@expo/ui/swift-ui/modifiers';
import { useLayoutEffect, useRef, useState } from 'react';

import { EntryField, type EntryFieldRef } from '../../../../modules/native-drag';
import type { Task } from '../../../model';
import { EMPTY_CIRCLE } from '../../../ui/leading';
import { SECONDARY, rowChrome, rowHitShape, secondaryText } from '../../../ui/theme';

/**
 * The task's subtasks (tap one to open its details) and an "Add Subtask" row. Subtasks typed here
 * are only listed (`pending`); they are created on Done, and so is the text still in the field (`typed`).
 */
export function SubtaskList({
  subtasks,
  pending,
  typed,
  onOpen,
  onAdd,
  onType,
  accent,
}: {
  subtasks: readonly Task[];
  pending: readonly string[];
  typed: string;
  onOpen: (uid: string) => void;
  onAdd: (title: string) => void;
  onType: (text: string) => void;
  accent: string;
}) {
  const field = useRef<EntryFieldRef>(null);
  // The native field reads it once, so it needn't follow every edit.
  const [initialText] = useState(typed);
  // The text in the native field. Return empties the field itself, and a late clear() would take
  // what was typed since. So only text that Done added, when its move then failed, is cleared here.
  const inField = useRef(typed);
  useLayoutEffect(() => {
    if (typed || !inField.current) return;
    inField.current = '';
    field.current?.clear().catch(() => {});
  }, [typed]);

  return (
    <Section title="Subtasks">
      {subtasks.map((child) => (
        <Button
          key={child.uid}
          testID={`subtask-${child.uid}`}
          onPress={() => onOpen(child.uid)}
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
        onSubmit={(title) => {
          inField.current = '';
          onAdd(title);
        }}
        onChangeText={(text) => {
          inField.current = text;
          onType(text);
        }}
        modifiers={rowChrome(10)}
      />
    </Section>
  );
}
