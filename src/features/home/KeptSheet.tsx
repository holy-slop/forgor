import { BottomSheet, Button, HStack, List, Section, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, font, padding, presentationDetents } from '@expo/ui/swift-ui/modifiers';
import { useEffect, useSyncExternalStore } from 'react';
import { copyText } from '../../platform/clipboard';
import { useEditingActivity } from '../../ui/editingActivity';
import type { AccountStore } from '../../data/accountStore';

export type KeptTarget = { url: string; name: string };

const idle = () => () => {};
const none = () => undefined;

/**
 * FX6 round 5: titles kept for Copy/Discard in a list that is gone, reachable from Home's notice.
 * They are never sent; the user copies or discards each one, or all of them. Queued writes of the
 * list are not this sheet's (the notice's own Discard covers them).
 */
export function KeptSheet({ store, target, onClose }: {
  store: Pick<AccountStore, 'subscribe' | 'getSnapshot' | 'keptTitles' | 'discardKept'>;
  target?: KeptTarget;
  onClose: () => void;
}) {
  // Follows the store only while open (a closed sheet needs nothing from it).
  useSyncExternalStore(target ? store.subscribe : idle, target ? store.getSnapshot : none);
  const kept = target ? store.keptTitles(target.url) : [];
  const empty = !!target && !kept.length;
  // The conflict editor doesn't open over an open sheet.
  useEditingActivity(!!target && !empty);
  useEffect(() => {
    if (empty) onClose(); // all discarded (here or elsewhere)
  }, [empty, onClose]);
  return (
    <BottomSheet testID="kept-sheet" isPresented={!!target && !empty}
      onIsPresentedChange={(shown) => { if (!shown) onClose(); }}>
      <VStack modifiers={[presentationDetents(['medium', 'large'])]}>
        <HStack modifiers={[padding({ all: 16 })]}>
          <Text testID="kept-sheet-title" modifiers={[font({ textStyle: 'headline' })]}>
            {`Unsaved Titles in ‘${target?.name ?? ''}’`}
          </Text>
          <Spacer />
          <Button label="Done" testID="kept-sheet-done" modifiers={[accessibilityLabel('Done')]} onPress={onClose} />
        </HStack>
        <List>
          <Section footer={<Text>These titles were typed when the list went away. They aren’t saved to the server.</Text>}>
            {kept.map(({ id, title }) => (
              <VStack key={id} alignment="leading" spacing={6}>
                <Text testID={'home-kept-' + id}>{title}</Text>
                <HStack spacing={16}>
                  <Button label="Copy" testID={'home-kept-copy-' + id}
                    modifiers={[buttonStyle('borderless'), accessibilityLabel('Copy unsaved title')]} onPress={() => copyText(title)} />
                  <Button label="Discard" role="destructive" testID={'home-kept-discard-' + id}
                    modifiers={[buttonStyle('borderless'), accessibilityLabel('Discard unsaved title')]}
                    onPress={() => target && store.discardKept(target.url, id)} />
                </HStack>
              </VStack>
            ))}
          </Section>
          <Button label="Discard All" role="destructive" testID="home-kept-discard-all"
            modifiers={[accessibilityLabel(`Discard ${kept.length} unsaved title${kept.length === 1 ? '' : 's'}`)]}
            onPress={() => target && store.discardKept(target.url)} />
        </List>
      </VStack>
    </BottomSheet>
  );
}
