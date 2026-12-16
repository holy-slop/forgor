import { Image, HStack, Text } from '@expo/ui/swift-ui';
import { accessibilityLabel, font, foregroundStyle, lineLimit } from '@expo/ui/swift-ui/modifiers';
import { dueDate, isAllDay, isOverdue, type Task } from '../../model';
import { SECONDARY, secondaryText } from '../../ui/theme';
import { dayString, quickPickDay } from './details/dueLogic';

export function formatDue(due: string, now = new Date()) {
  const d = dueDate(due);
  const day = dayString(d);
  const label =
    day === dayString(now)
      ? 'Today'
      : day === quickPickDay('tomorrow', now)
        ? 'Tomorrow'
        : d > now && d < new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7)
          ? d.toLocaleDateString(undefined, { weekday: 'long' })
          : d.toLocaleDateString(undefined, {
              month: 'short',
              day: 'numeric',
              year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric',
            });
  return isAllDay(due)
    ? label
    : label + ' ' + d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

const small = font({ textStyle: 'footnote' });
export function rowMetadata({ tags }: Task, count?: number) {
  return [tags.map((t) => '#' + t).join(' '), count ? count + ' subtask' + (count === 1 ? '' : 's') : '']
    .filter(Boolean)
    .join(' · ');
}

export function TaskRowDetails({ task, count }: { task: Task; count?: number }) {
  const { due, notes, recurrence } = task;
  const metadata = rowMetadata(task, count);
  return (
    <>
      {notes ? <Text modifiers={[small, secondaryText, lineLimit(2)]}>{notes}</Text> : null}
      {due || recurrence ? (
        <HStack spacing={5}>
          {due ? (
            <Text
              modifiers={[
                small,
                foregroundStyle(!task.completed && isOverdue(due, new Date()) ? 'red' : SECONDARY),
              ]}
            >
              {formatDue(due)}
            </Text>
          ) : null}
          {recurrence ? (
            <Image systemName="repeat" size={13} modifiers={[secondaryText, accessibilityLabel('Repeats')]} />
          ) : null}
        </HStack>
      ) : null}
      {metadata ? <Text modifiers={[small, secondaryText]}>{metadata}</Text> : null}
    </>
  );
}
