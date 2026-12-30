import { Box, OutlinedTextField, Row, Text, useNativeState } from '@expo/ui/jetpack-compose';
import { background, clip, fillMaxWidth, semantics, Shapes, size, testID, weight } from '@expo/ui/jetpack-compose/modifiers';
import { useState } from 'react';

import { ColorField } from '../../../modules/forgor-compose';
import { Dialog } from '../components/Dialog';

/** `#RRGGBB` of what was typed, with or without the `#`; undefined while it isn't a colour. */
const hexOf = (typed: string) => /^#?[0-9a-f]{6}$/i.test(typed.trim()) ? '#' + typed.trim().replace(/^#/, '').toUpperCase() : undefined;

/** Any colour, by touch or as a hex code: Android has no colour picker of its own. Mount it to open it. */
export function ColorDialog({ color, onPick, onClose }: { color: string; onPick(hex: string): void; onClose(): void }) {
  const [picked, setPicked] = useState(hexOf(color) ?? '#007AFF');
  const [valid, setValid] = useState(true);
  const text = useNativeState(picked);
  return (
    <Dialog isPresented title="Custom Colour" onDismiss={onClose}
      confirm={{ label: 'OK', testID: 'color-ok', disabled: !valid, onPress: () => { onPick(picked); onClose(); } }}
      cancel={{ label: 'Cancel', testID: 'color-cancel', onPress: onClose }}>
      <ColorField color={picked} onChange={hex => {
        setPicked(hex);
        setValid(true);
        text.set(hex);
      }} />
      <Row verticalAlignment="center" horizontalArrangement={{ spacedBy: 16 }} modifiers={[fillMaxWidth()]}>
        <Box modifiers={[size(48, 48), clip(Shapes.Circle), background(picked)]} />
        <OutlinedTextField value={text} singleLine isError={!valid} maxLength={7} modifiers={[weight(1), testID('color-hex'), semantics({ contentDescription: 'Hex code' })]}
          keyboardOptions={{ capitalization: 'characters', autoCorrectEnabled: false, keyboardType: 'ascii', imeAction: 'done' }}
          onValueChange={typed => {
            const hex = hexOf(typed);
            setValid(hex !== undefined);
            if (hex) setPicked(hex);
          }}>
          <OutlinedTextField.Label><Text>Hex code</Text></OutlinedTextField.Label>
        </OutlinedTextField>
      </Row>
    </Dialog>
  );
}
