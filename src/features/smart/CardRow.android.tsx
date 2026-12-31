import { Column, FlowRow, Row, Text } from '@expo/ui/jetpack-compose';
import { clickable, fillMaxWidth, padding, semantics, testID, weight } from '@expo/ui/jetpack-compose/modifiers';
import type { ReactNode } from 'react';

import { spoken, unspoken } from '../../../modules/forgor-compose';
import { HeldMark } from '../../ui/components/HeldMark';
import { ROW_SIDE_INSET, useColors } from '../../ui/theme';
import { CompletionCircle, ROW_END, ROW_GAP } from '../tasks/TaskRowControls';

/** Between the title and what is beside it, as in a reminder's row. */
const TITLE_GAP = 6;

/** A board's card among reminders, laid out like their rows (`TaskRow`). A tap opens it. */
export function CardRow({ id, testID: rowID, title, label, done, color, held, onToggle, onOpen, children }: {
  id: string;
  testID: string;
  title: string;
  /** What TalkBack says. */
  label: string;
  done: boolean;
  /** The filled circle's. */
  color: string;
  /** It waits on a conflict. */
  held: boolean;
  onToggle(): void;
  onOpen(): void;
  /** Below the title. */
  children?: ReactNode;
}) {
  const { onSurface, onSurfaceVariant } = useColors();
  return (
    <Row verticalAlignment="top" modifiers={[fillMaxWidth(), padding(0, 0, ROW_END, 0)]}>
      <CompletionCircle uid={'card-' + id} title={title} completed={done} color={color} onToggle={onToggle} />
      <Column modifiers={[
        testID(rowID), weight(1), semantics({ contentDescription: label }), spoken({ button: true }), clickable(onOpen, { indication: false }),
        padding(TITLE_GAP, ROW_GAP, TITLE_GAP, ROW_GAP), unspoken(),
      ]}>
        <Text color={done ? onSurfaceVariant : onSurface} style={{ typography: 'bodyLarge' }}>{title}</Text>
        {children}
      </Column>
      {held ? <Column modifiers={[padding(TITLE_GAP, ROW_GAP, ROW_SIDE_INSET - ROW_END, 0)]}><HeldMark kind="card" id={id} /></Column> : null}
    </Row>
  );
}

/** A line of small things below a title that wraps. */
export function Pills({ children }: { children: ReactNode }) {
  return (
    <FlowRow horizontalArrangement={{ spacedBy: 4 }} verticalArrangement={{ spacedBy: 4 }} modifiers={[padding(0, 4, 0, 2)]}>
      {children}
    </FlowRow>
  );
}
