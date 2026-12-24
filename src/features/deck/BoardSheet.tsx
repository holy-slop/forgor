import { BottomSheet, Button, HStack, List, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, font, listStyle, padding, tint } from '@expo/ui/swift-ui/modifiers';

import { useEditingActivity } from '../../ui/editingActivity';
import { rowChrome } from '../../ui/theme';
import type { Actions } from './Cards';

/** A card's Move to… sheet. Board, column and tag commands live in Board Settings. */
export type Panel = { kind: 'Move to'; card: number };

interface Props {
  alert?: React.ReactNode;
  panel: Panel | null;
  show: (panel: Panel | null) => void;
  actions: Actions;
  select: (id: number) => void;
}

export function BoardSheet({ alert, panel, show, actions, select }: Props) {
  const { controller, accent } = actions;
  // The conflict editor doesn't open over an open sheet.
  useEditingActivity(!!panel);
  const { stacks } = controller.getSnapshot();
  const close = () => show(null);
  const card = panel ? controller.card(panel.card) : undefined;
  const targets = stacks.filter(s => s.id !== card?.stackId);
  return (
    <BottomSheet isPresented={!!panel} onIsPresentedChange={shown => { if (!shown) close(); }}>
      <VStack spacing={20} modifiers={[padding({ all: 20 }), tint(accent)]}>
        <HStack>
          <Text modifiers={[font({ textStyle: 'headline' })]}>Move to</Text>
          <Spacer />
          <Button label="Cancel" testID="deck-close" modifiers={[accessibilityLabel('Cancel')]} onPress={close} />
        </HStack>
        {panel ? (
          <List modifiers={[listStyle('plain')]}>
            {!targets.length ? <Text modifiers={rowChrome(10)}>Add another column to move cards.</Text> : null}
            {targets.map(s => (
              <Button key={s.id} label={s.title} testID={`move-to-${s.id}`}
                modifiers={[...rowChrome(10), accessibilityLabel('Move to ' + s.title)]}
                onPress={() => {
                  controller.moveCardToStackEnd(panel.card, s.id);
                  select(s.id);
                  close();
                }} />
            ))}
          </List>
        ) : null}
        {panel ? alert : null}
      </VStack>
    </BottomSheet>
  );
}
