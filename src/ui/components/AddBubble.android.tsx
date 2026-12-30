import { FloatingActionButton, Spacer } from '@expo/ui/jetpack-compose';
import { height, semantics, testID } from '@expo/ui/jetpack-compose/modifiers';

import { badgeInk } from '../theme';
import { Glyph } from './Glyph';

/** The button's size and the room `Screen` keeps around it: what a list leaves free at its end. */
export const BUBBLE = 56 + 2 * 16;

/** As a list's last row: the last real one can scroll clear of the + button. */
export function AddBubbleInset() {
  return <Spacer modifiers={[height(BUBBLE)]} />;
}

/** The round + button in the list colour. `Screen` puts it at the bottom right: pass it as `floating`. */
export function AddBubble({ color, label, testID: id, onPress }: {
  color: string;
  /** What TalkBack says, e.g. "New Reminder". */
  label: string;
  testID: string;
  onPress: () => void;
}) {
  return (
    <FloatingActionButton containerColor={color} onClick={onPress} modifiers={[testID(id), semantics({ contentDescription: label })]}>
      <FloatingActionButton.Icon>
        <Glyph name="plus" tint={badgeInk(color)} />
      </FloatingActionButton.Icon>
    </FloatingActionButton>
  );
}
