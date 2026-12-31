import { Box } from '@expo/ui/jetpack-compose';
import { clickable, padding, semantics, testID, toggleable } from '@expo/ui/jetpack-compose/modifiers';
import type { ColorValue } from 'react-native';

import { spoken } from '../../../modules/forgor-compose';
import { Glyph } from '../../ui/components/Glyph';
import { EMPTY_CIRCLE, LEADING_SIZE, useLeadingAlignment } from '../../ui/leading';
import { ROW_SIDE_INSET, useColors } from '../../ui/theme';

/**
 * The room above and below a row's content. The controls and the title carry it themselves, so that all
 * of the row can be tapped.
 */
export const ROW_GAP = 10;
/** Between the circle and the title, 12 in all, and between the controls at the end. */
const INNER_GAP = 6;
/** Around the symbol before the title. */
export const LEADING_PADDING = [ROW_SIDE_INSET, ROW_GAP, INNER_GAP, ROW_GAP] as const;
/** Around a control at the end: 44 dp wide with its symbol, and as high as the row. */
const END_GAP = 12;
/** What the row itself leaves free at the end, so that the last symbol ends at `ROW_SIDE_INSET`. */
export const ROW_END = ROW_SIDE_INSET - END_GAP;

/** The completion circle; filled in the list colour when completed, a grey outline when not. */
export function CompletionCircle({ uid, title, completed, color, onToggle, testID: id, label }: {
  uid: string;
  title: string;
  completed: boolean;
  color: string;
  onToggle: () => void;
  /** Defaults to `check-${uid}`. */
  testID?: string;
  /** What TalkBack says; defaults to one naming the title. */
  label?: string;
}) {
  return (
    <Box modifiers={[
      testID(id ?? `check-${uid}`),
      semantics({ contentDescription: label ?? (completed ? `Mark “${title}” as not completed` : `Complete “${title}”`) }),
      toggleable(completed, onToggle, { role: 'checkbox' }), padding(...LEADING_PADDING), useLeadingAlignment(),
    ]}>
      <Glyph name={completed ? 'largecircle.fill.circle' : 'circle'} size={LEADING_SIZE} tint={completed ? color : EMPTY_CIRCLE} />
    </Box>
  );
}

/** Selection mode's circle in place of the completion circle: same size and place. */
export function SelectionCircle({ selected, color }: { selected?: boolean; color: string }) {
  return (
    <Box modifiers={[padding(...LEADING_PADDING), useLeadingAlignment()]}>
      <Glyph name={selected ? 'checkmark.circle.fill' : 'circle'} size={LEADING_SIZE} tint={color} />
    </Box>
  );
}

/** A symbol at the end of the row, on the title's first line. */
function EndButton({ icon, tint, label, testID: id, onPress }: {
  icon: string; tint: ColorValue; label: string; testID: string; onPress(): void;
}) {
  return (
    <Box modifiers={[
      testID(id), semantics({ contentDescription: label }), spoken({ button: true }), clickable(onPress),
      padding(END_GAP, ROW_GAP, END_GAP, ROW_GAP), useLeadingAlignment(),
    ]}>
      <Glyph name={icon} size={20} tint={tint} />
    </Box>
  );
}

/** The chevron that shows or hides a task's subtasks; nothing when it has none. */
export function DisclosureChevron({ uid, title, hasChildren, isCollapsed, onToggle }: {
  uid: string;
  title: string;
  hasChildren: boolean;
  isCollapsed: boolean;
  onToggle: () => void;
}) {
  const { onSurfaceVariant } = useColors();
  if (!hasChildren) return null;
  return (
    <EndButton icon={isCollapsed ? 'chevron.down' : 'chevron.up'} tint={onSurfaceVariant} testID={`disclosure-${uid}`}
      label={isCollapsed ? `Show subtasks of “${title}”` : `Hide subtasks of “${title}”`} onPress={onToggle} />
  );
}

/** The ⓘ on the row being edited: opens the task's details. */
export function InfoButton({ uid, title, color, onPress, testID: id }: {
  uid: string;
  title: string;
  color: string;
  onPress: () => void;
  /** Defaults to `info-${uid}`. */
  testID?: string;
}) {
  return <EndButton icon="info.circle" tint={color} testID={id ?? `info-${uid}`} label={`Details of “${title}”`} onPress={onPress} />;
}
