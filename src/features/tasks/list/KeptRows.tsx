import { Button, HStack, Text, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle } from '@expo/ui/swift-ui/modifiers';
import { useSyncExternalStore } from 'react';
import { copyText } from '../../../platform/clipboard';
import type { TaskListController } from '../../../data/taskListController';
import { rowChrome } from '../../../ui/theme';

/**
 * FX6 C1: titles typed but not committed when the list went away. They are never sent: the user
 * copies or discards each one (several for one task each get a row).
 */
export function KeptRows({ controller }: { controller: TaskListController }) {
  const { kept } = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  return kept.map(({ id, title }) => (
    <VStack key={id} alignment="leading" spacing={6} modifiers={rowChrome(10)}>
      <Text testID={'kept-' + id}>{'Unsaved title: ' + title}</Text>
      <HStack spacing={16}>
        <Button label="Copy" testID={'kept-copy-' + id} modifiers={[buttonStyle('borderless'), accessibilityLabel('Copy unsaved title')]}
          onPress={() => copyText(title)} />
        <Button label="Discard" role="destructive" testID={'kept-discard-' + id}
          modifiers={[buttonStyle('borderless'), accessibilityLabel('Discard unsaved title')]} onPress={() => controller.discardKept(id)} />
      </HStack>
    </VStack>
  ));
}
