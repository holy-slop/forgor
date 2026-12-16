import { Button, Image, HStack, Text } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, font, foregroundStyle, lineLimit } from '@expo/ui/swift-ui/modifiers';
import { dueDate, isAllDay, isOverdue, type Task } from '../../model';
import { SECONDARY, secondaryText } from '../../ui/theme';
import { openLinkNatively } from '../../platform/openLinkNatively';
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
export function TaskRowDetails({
  task,
  listName,
  count,
  selecting,
}: {
  task: Task;
  listName?: string;
  count?: number;
  selecting: boolean;
}) {
  const { url, due, notes, tags, recurrence } = task;
  const metadata = [tags.map((t) => '#' + t).join(' '), count ? count + ' subtask' + (count === 1 ? '' : 's') : '']
    .filter(Boolean)
    .join(' · ');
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
      {url && !selecting && /^https?:\/\//i.test(url) ? (
        <Button
          testID={'url-' + task.uid}
          onPress={() => void openLinkNatively(url)}
          modifiers={[buttonStyle('borderless'), accessibilityLabel('Open ' + url)]}
        >
          <Text modifiers={[small, lineLimit(1)]}>{url}</Text>
        </Button>
      ) : null}
      {listName ? <Text modifiers={[small, secondaryText]}>{listName}</Text> : null}
    </>
  );
}
