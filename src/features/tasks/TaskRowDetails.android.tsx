import { FlowRow, Row, Text } from '@expo/ui/jetpack-compose';
import { padding } from '@expo/ui/jetpack-compose/modifiers';

import { isOverdue, type Task } from '../../model';
import { Glyph } from '../../ui/components/Glyph';
import { TagPill } from '../../ui/components/TagPill';
import { formatDue } from '../../ui/dateFormat';
import { useTagColor } from '../../ui/TagColorContext';
import { useColors } from '../../ui/theme';
import { rowMetadata } from './rowProps';

export { rowMetadata };

/** Below a row's title: notes, subtask count, list name. */
export const SMALL = { typography: 'bodyMedium' } as const;

/** Tags as coloured pills; a component of its own so the colour context is read where it renders. */
export function TagPills({ tags }: { tags: string[] }) {
  const colorOf = useTagColor();
  return (
    <FlowRow horizontalArrangement={{ spacedBy: 4 }} verticalArrangement={{ spacedBy: 4 }} modifiers={[padding(0, 4, 0, 2)]}>
      {tags.map(tag => <TagPill key={tag} tag={tag} color={colorOf(tag)} />)}
    </FlowRow>
  );
}

export function TaskRowDetails({ task, count }: { task: Task; count?: number }) {
  const { onSurfaceVariant, error } = useColors();
  const { due, notes, recurrence } = task;
  const metadata = rowMetadata(task, count).join(' · ');
  return (
    <>
      {notes ? <Text color={onSurfaceVariant} maxLines={2} overflow="ellipsis" style={SMALL}>{notes}</Text> : null}
      {due || recurrence ? (
        <Row verticalAlignment="center" horizontalArrangement={{ spacedBy: 6 }}>
          {due ? (
            <Text color={!task.completed && isOverdue(due, new Date()) ? error : onSurfaceVariant} style={SMALL}>{formatDue(due)}</Text>
          ) : null}
          {recurrence ? <Glyph name="repeat" size={16} tint={onSurfaceVariant} label="Repeats" /> : null}
        </Row>
      ) : null}
      {task.tags.length ? <TagPills tags={task.tags} /> : null}
      {metadata ? <Text color={onSurfaceVariant} style={SMALL}>{metadata}</Text> : null}
    </>
  );
}
