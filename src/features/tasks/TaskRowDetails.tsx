import { Image, HStack, Text } from '@expo/ui/swift-ui';
import { accessibilityLabel, font, foregroundStyle, lineLimit } from '@expo/ui/swift-ui/modifiers';
import { dueDate, isAllDay, isOverdue, type Task } from '../../model';
import { TagPill } from '../../ui/components/TagPill';
import { useTagColor } from '../../ui/TagColorContext';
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
/** Text pieces of the metadata line; tags are shown as pills instead. */
export function rowMetadata(_task: Task, count?: number): string[] {
  return count ? [count + ' subtask' + (count === 1 ? '' : 's')] : [];
}

/** Tags as coloured pills; a component of its own so the colour context is read where it renders. */
export function TagPills({ tags }: { tags: string[] }) {
  const colorOf = useTagColor();
  return (
    <HStack spacing={4}>
      {tags.map((tag) => (
        <TagPill key={tag} tag={tag} color={colorOf(tag)} />
      ))}
    </HStack>
  );
}

export function TaskRowDetails({ task, count }: { task: Task; count?: number }) {
  const { due, notes, recurrence } = task;
  const metadata = rowMetadata(task, count).join(' · ');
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
      {task.tags.length ? <TagPills tags={task.tags} /> : null}
      {metadata ? <Text modifiers={[small, secondaryText]}>{metadata}</Text> : null}
    </>
  );
}
