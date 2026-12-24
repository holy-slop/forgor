import { Button, Group, HStack, SwipeActions, Text, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityAddTraits,
  accessibilityLabel,
  accessibilityValue,
  buttonStyle,
  Animation,
  animation,
  disabled,
  font,
  lineLimit,
  foregroundStyle,
  frame,
  opacity,
  padding,
} from '@expo/ui/swift-ui/modifiers';
import { memo } from 'react';

import type { VisibleRow } from '../../model';
import { formatDue } from '../../ui/dateFormat';
import { rowChrome, rowHitShape, SECONDARY, secondaryText } from '../../ui/theme';
import { openLinkNatively } from '../../platform/openLinkNatively';
import { EditableTitle } from './EditableTitle';
import { CompletionCircle, DisclosureChevron, InfoButton, SelectionCircle } from './TaskRowControls';
import { rowMetadata, TaskRowDetails } from './TaskRowDetails';
import { TaskSwipeActions } from './TaskSwipeActions';
import type { RowActions } from './useRowActions';

/** Leading indent per nesting level. */
export const INDENT = 30;

/** No lines, 10 pt top and bottom (the user found the iOS default gap too big). */
const taskRowChrome = rowChrome(10);
const small = font({ textStyle: 'footnote' });

interface TaskRowProps {
  row: VisibleRow;
  listName?: string;
  titleAction?: { label: string; onPress: () => void };
  collapsedCount?: number;
  selected?: boolean;
  onSelect?: (uid: string) => void;
  isEditing: boolean;
  /** A visible sibling sits above this row, so swipe "Indent" can nest it there. */
  canIndent: boolean;
  actions: RowActions;
  /** Opens the details sheet; the ⓘ shows on the row being edited, like Reminders. */
  onInfo?: (uid: string) => void;
  /**
   * A queued move is bringing the task here (it syncs when the app is back online): dimmed,
   * labelled "Moving", and nothing on it can be tapped (decision 9).
   */
  moving?: boolean;
}

/**
 * One Reminders-style row: completion circle, title (tap to edit), optional notes/due line,
 * disclosure chevron. Swipe actions wrap the whole row.
 */
export const TaskRow = memo(function TaskRow({
  row,
  isEditing,
  canIndent,
  actions,
  onInfo,
  listName,
  titleAction,
  collapsedCount,
  selected,
  onSelect,
  moving,
}: TaskRowProps) {
  const { task, uid, depth, hasChildren, isCollapsed } = row;
  const completed = task.completed;

  const titleButton = moving ? undefined : titleAction ?? (!actions.readOnly && !onSelect
    ? { label: 'Edit ' + (task.title || 'reminder'), onPress: () => actions.startEditing(uid) }
    : undefined);
  const title = (
    <Text
      testID={titleButton ? undefined : `title-${uid}`}
      modifiers={[
        frame({ maxWidth: Infinity, alignment: 'leading' }),
        rowHitShape(),
        foregroundStyle(completed ? SECONDARY : 'primary'),
        animation(Animation.easeInOut({ duration: 0.25 }), completed),
      ]}
    >
      {task.title || ' '}
    </Text>
  );

  const { url } = task;
  const count = isCollapsed ? collapsedCount : undefined;
  const details = <TaskRowDetails task={task} count={count} />;
  const editColumn = !isEditing && !titleAction && !!titleButton;
  // The explicit edit label replaces SwiftUI's combined child descriptions.
  const detailValue = editColumn
    ? [task.notes, task.due && formatDue(task.due), task.recurrence && 'Repeats', ...task.tags.map(t => '#' + t), ...rowMetadata(task, count)]
        .filter(Boolean).join(', ')
    : '';
  const content = (
    <HStack
      alignment="firstTextBaseline"
      spacing={12}
      modifiers={[padding({ leading: depth * INDENT, vertical: 2 })]}
    >
      {onSelect ? (
        <SelectionCircle selected={selected} color={actions.accent} />
      ) : (
        <CompletionCircle
          uid={uid}
          title={task.title}
          completed={completed}
          color={actions.accent}
          onToggle={() => actions.toggleCompleted(uid, !completed)}
        />
      )}
      <VStack
        alignment="leading"
        spacing={2}
        modifiers={[
          frame({ maxWidth: Infinity, alignment: 'leading' }),
          rowHitShape(),
        ]}
      >
        {isEditing ? (
          <EditableTitle
            key={uid}
            label={task.title ? 'Title' : 'New reminder'}
            onDue={actions.acceptDue}
            uid={uid}
            initialTitle={actions.drafts.get(uid) ?? task.title}
            drafts={actions.drafts}
            blocked={actions.blocked}
            registerField={actions.registerField}
            onSubmitTitle={actions.submitTitle}
            onBlurTitle={actions.blurTitle}
            onFocusTitle={actions.focusTitle}
            onBackspaceEmpty={actions.backspaceEmpty}
          />
        ) : titleButton ? (
          <Button
            testID={`title-${uid}`}
            modifiers={[
              buttonStyle('plain'),
              accessibilityLabel(titleButton.label),
              ...(detailValue ? [accessibilityValue(detailValue)] : []),
            ]}
            onPress={titleButton.onPress}
          >
            {editColumn ? (
              <VStack alignment="leading" spacing={2} modifiers={[rowHitShape()]}>
                {title}
                {details}
              </VStack>
            ) : title}
          </Button>
        ) : title}
        {editColumn ? null : details}
        {url && !onSelect && /^https?:\/\//i.test(url) ? (
          <Button
            testID={'url-' + task.uid}
            onPress={() => void openLinkNatively(url)}
            modifiers={[buttonStyle('borderless'), accessibilityLabel('Open ' + url)]}
          >
            <Text modifiers={[small, lineLimit(1)]}>{url}</Text>
          </Button>
        ) : null}
        {listName ? <Text modifiers={[small, secondaryText]}>{listName}</Text> : null}
        {moving ? <Text testID={'moving-' + uid} modifiers={[small, secondaryText]}>Moving</Text> : null}
      </VStack>
      {!moving && !onSelect && (isEditing || actions.readOnly) && onInfo ? (
        <InfoButton uid={uid} title={task.title} color={actions.accent} onPress={() => onInfo(uid)} />
      ) : null}
      {onSelect ? null : (
        <DisclosureChevron
          uid={uid}
          title={task.title}
          hasChildren={hasChildren}
          isCollapsed={isCollapsed}
          onToggle={() => actions.toggleCollapsed(uid)}
        />
      )}
    </HStack>
  );

  if (moving)
    return (
      <Group modifiers={[...taskRowChrome, disabled(true), opacity(0.5)]}>{content}</Group>
    );
  if (onSelect)
    return (
      <Group modifiers={taskRowChrome}>
        <Button
          testID={'select-' + uid}
          modifiers={[
            buttonStyle('plain'),
            accessibilityLabel(task.title || 'Reminder'),
            ...(selected ? [accessibilityAddTraits(['isSelected'])] : []),
          ]}
          onPress={() => onSelect(uid)}
        >
          {content}
        </Button>
      </Group>
    );
  if (actions.readOnly) return <Group modifiers={taskRowChrome}>{content}</Group>;

  // No testID on the row container: SwiftUI propagates an outer accessibilityIdentifier to
  // every element inside it, which would hide the title-/check-/disclosure- ids below.
  return (
    <SwipeActions modifiers={taskRowChrome}>
      {content}
      <TaskSwipeActions uid={uid} depth={depth} canIndent={canIndent} actions={actions} />
    </SwipeActions>
  );
});
