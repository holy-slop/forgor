import { Button, Image } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle } from '@expo/ui/swift-ui/modifiers';

import type { DeckStack } from '../../data/deck';
import { EMPTY_CIRCLE, LEADING_SIZE, useLeadingAlignment } from '../../ui/leading';
import { CompletionCircle } from '../tasks/TaskRowControls';
import type { RowLeading } from './board';

/** A column as the leading control needs it: its place in the board, its title, whether it is the done column. */
export type BoardColumn = Pick<DeckStack, 'id' | 'title' | 'isDoneColumn'>;

const NEXT = 'arrow.right.circle';

/**
 * A card row's leading control (`rowLeading`): the completion circle (`check-card-<id>`), or the
 * (->) that moves the card to the next column (`card-next-<id>`), the same size and alignment, in the
 * board colour.
 */
export function LeadingControl({ id, title, leading, columns, accent, onPress }: {
  id: number;
  title: string;
  leading: RowLeading;
  columns: readonly BoardColumn[];
  accent: string;
  onPress: () => void;
}) {
  const alignment = useLeadingAlignment();
  if (leading.kind === 'circle') {
    return <CompletionCircle uid={`card-${id}`} title={title} completed={leading.checked} color={accent} onToggle={onPress} />;
  }
  const { action } = leading;
  const target = action.kind === 'move' ? columns.find(column => column.id === action.stackId)?.title : undefined;
  return (
    // An Image child: `systemImage` needs a label, which would show beside the symbol.
    <Button testID={`card-next-${id}`} onPress={onPress}
      modifiers={[buttonStyle('borderless'), accessibilityLabel(target ? 'Move to ' + target : 'Move to the next column')]}>
      <Image systemName={NEXT} size={LEADING_SIZE} color={accent} modifiers={[alignment]} />
    </Button>
  );
}

/** A new card's leading control before it is saved: the same symbol, not yet a button. */
export function LeadingMark({ leading, accent }: { leading: RowLeading; accent: string }) {
  const alignment = useLeadingAlignment();
  if (leading.kind === 'next') return <Image systemName={NEXT} size={LEADING_SIZE} color={accent} modifiers={[alignment]} />;
  return <Image systemName={leading.checked ? 'largecircle.fill.circle' : 'circle'} size={LEADING_SIZE}
    color={leading.checked ? accent : EMPTY_CIRCLE} modifiers={[alignment]} />;
}
