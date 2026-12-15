import { Text } from '@expo/ui/swift-ui';
import { font, foregroundStyle, lineLimit } from '@expo/ui/swift-ui/modifiers';

import { dueDate, isAllDay, isOverdue, type Task } from '../../model';
import { SECONDARY, secondaryText } from '../../ui/theme';

function formatDue(due: string): string {
  const d = dueDate(due);
  const day = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return isAllDay(due) ? day : `${day}, ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
}

/** The secondary lines under a task's title: first line of the notes, then the due date. */
export function TaskRowDetails({ task }: { task: Task }) {
  return (
    <>
      {task.notes ? <Text modifiers={[font({ size: 15 }), secondaryText, lineLimit(1)]}>{task.notes}</Text> : null}
      {task.due ? (
        <Text
          modifiers={[
            font({ size: 15 }),
            // Reminders: red only when overdue. Evaluated at render; a list left open over
            // midnight updates on its next render.
            foregroundStyle(!task.completed && isOverdue(task.due, new Date()) ? 'red' : SECONDARY),
          ]}>
          {formatDue(task.due)}
        </Text>
      ) : null}
    </>
  );
}
