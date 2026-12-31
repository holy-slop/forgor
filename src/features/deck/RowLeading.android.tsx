import { Box } from '@expo/ui/jetpack-compose';
import { clickable, padding, semantics, testID, type ModifierConfig } from '@expo/ui/jetpack-compose/modifiers';

import { spoken } from '../../../modules/forgor-compose';
import { Glyph } from '../../ui/components/Glyph';
import { EMPTY_CIRCLE, LEADING_SIZE, useLeadingAlignment } from '../../ui/leading';
import { CompletionCircle, LEADING_PADDING } from '../tasks/TaskRowControls';
import type { RowLeading } from './board';
import { targetOf, type LeadingControlProps } from './boardProps';

export type { BoardColumn } from './boardProps';

const NEXT = 'arrow.right.circle';

/** What comes before a card's title: the completion circle, or in Columns the arrow to the next column. */
export function LeadingControl({ id, title, leading, columns, accent, onPress }: LeadingControlProps) {
  if (leading.kind === 'circle') {
    return <CompletionCircle uid={`card-${id}`} title={title} completed={leading.checked} color={accent} onToggle={onPress} />;
  }
  return (
    <LeadingMark leading={leading} accent={accent} modifiers={[
      testID(`card-next-${id}`), semantics({ contentDescription: targetOf(leading, columns) }), spoken({ button: true }), clickable(onPress),
    ]} />
  );
}

/** The same symbol where it isn't a button: before a card that isn't stored yet, and on a read-only board. */
export function LeadingMark({ leading, accent, modifiers = [] }: { leading: RowLeading; accent: string; modifiers?: ModifierConfig[] }) {
  const isEmpty = leading.kind === 'circle' && !leading.checked;
  return (
    <Box modifiers={[...modifiers, padding(...LEADING_PADDING), useLeadingAlignment()]}>
      <Glyph name={leading.kind === 'next' ? NEXT : leading.checked ? 'largecircle.fill.circle' : 'circle'} size={LEADING_SIZE}
        tint={isEmpty ? EMPTY_CIRCLE : accent} />
    </Box>
  );
}
