import {
  BottomSheet, Button, ColorPicker, HStack, Image, List, Menu, ScrollView, Spacer, Text, TextField, useNativeState, VStack,
} from '@expo/ui/swift-ui';
import {
  accessibilityLabel, buttonStyle, disabled, font, listStyle, padding, textInputAutocapitalization,
} from '@expo/ui/swift-ui/modifiers';
import { useState } from 'react';

import type { DeckBoardController } from '../../data/deck';
import { rowChrome, rowHitShape } from '../../ui/theme';
import { displayColor } from './board';
import { Badge } from './Cards';
import { labelChoices } from './details';
import { replaceText } from './nativeText';

type LabelPanel = 'picker' | 'new' | undefined;

export function CardLabels({ controller, id, panel, show, alert }: {
  controller: DeckBoardController; id: number;
  panel: LabelPanel; show: (panel: LabelPanel) => void; alert: React.ReactNode;
}) {
  const { board } = controller.getSnapshot();
  const labels = controller.card(id)?.labels ?? [];
  const name = useNativeState('');
  const [title, setTitle] = useState('');
  const [color, setColor] = useState(displayColor(board.color));
  const duplicate = board.labels.some(l => l.title === title);

  return (
    <HStack modifiers={[...rowChrome(10), buttonStyle('borderless')]}>
      <Text>Labels</Text>
      <ScrollView axes="horizontal" showsIndicators={false}>
        <HStack>
          {labels.map(label => (
            <Menu key={label.id} label={<Badge label={label} />} testID={'badge-' + label.id}
              modifiers={[accessibilityLabel(label.title + ' label options')]}>
              <Button label="Remove Label" testID={'remove-label-' + label.id}
                modifiers={[accessibilityLabel('Remove ' + label.title)]}
                onPress={() => controller.unassignLabel(id, label.id)} />
            </Menu>
          ))}
        </HStack>
      </ScrollView>
      <Button label="Add labels" systemImage="plus.circle" testID="pick-labels"
        modifiers={[accessibilityLabel('Choose labels')]} onPress={() => show('picker')} />
      <BottomSheet isPresented={!!panel} onIsPresentedChange={shown => { if (!shown) show(undefined); }}>
        <VStack spacing={16} modifiers={[padding({ all: 20 })]}>
          <HStack>
            <Text modifiers={[font({ textStyle: 'headline' })]}>{panel === 'new' ? 'New Label' : 'Labels'}</Text>
            <Spacer />
            <Button label={panel === 'new' ? 'Cancel' : 'Done'} testID="close-label-picker"
              modifiers={[accessibilityLabel(panel === 'new' ? 'Cancel new label' : 'Done choosing labels')]}
              onPress={() => show(panel === 'new' ? 'picker' : undefined)} />
          </HStack>
          {panel === 'new' ? (
            <VStack spacing={16}>
              <TextField autoFocus testID="new-label-title" placeholder="Label name" text={name}
                onTextChange={v => setTitle(v.trim())}
                modifiers={[accessibilityLabel('Label name'), textInputAutocapitalization('never')]} />
              {duplicate ? <Text>A label with this name already exists.</Text> : null}
              <ColorPicker label="Colour" testID="new-label-color" selection={color} supportsOpacity={false}
                modifiers={[accessibilityLabel('Label colour')]} onSelectionChange={setColor} />
              <Button label="Create and Assign" testID="create-card-label"
                modifiers={[accessibilityLabel('Create and assign label'), disabled(!title || duplicate)]}
                onPress={() => {
                  const label = controller.createLabel(title, color);
                  if (label !== undefined) controller.assignLabel(id, label);
                  show('picker');
                }} />
              <Spacer />
            </VStack>
          ) : (
            <List modifiers={[listStyle('plain')]}>
              <Button label="New Label…" testID="new-card-label" modifiers={[...rowChrome(10), accessibilityLabel('New label')]}
                onPress={() => { replaceText(name, ''); setTitle(''); show('new'); }} />
              {labelChoices(board.labels, labels).map(({ label, selected }) => (
                <Button key={label.id} testID={'toggle-label-' + label.id}
                  modifiers={[...rowChrome(10), accessibilityLabel(label.title + (selected ? ', selected' : ', unselected'))]}
                  onPress={() => {
                    if (selected) controller.unassignLabel(id, label.id);
                    else controller.assignLabel(id, label.id);
                  }}>
                  <HStack modifiers={[rowHitShape()]}>
                    <Badge label={label} />
                    <Spacer />
                    {selected ? <Image systemName="checkmark" /> : null}
                  </HStack>
                </Button>
              ))}
            </List>
          )}
          {panel ? alert : null}
        </VStack>
      </BottomSheet>
    </HStack>
  );
}
