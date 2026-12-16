import { Button, Image, Group, HStack, SwipeActions, Text, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  buttonStyle,
  Animation,
  animation,
  contentShape,
  foregroundStyle,
  frame,
  onTapGesture,
  padding,
  shapes,
} from '@expo/ui/swift-ui/modifiers';
import { memo } from 'react';

import type { VisibleRow } from '../../model';
import { rowChrome, SECONDARY } from '../../ui/theme';
import { EditableTitle } from './EditableTitle';
import { CompletionCircle, DisclosureChevron, InfoButton } from './TaskRowControls';
import { TaskRowDetails } from './TaskRowDetails';
import { TaskSwipeActions } from './TaskSwipeActions';
import type { RowActions } from './useRowActions';

/** Leading indent per nesting level. */
export const INDENT = 30;

/** No lines, 10 pt top and bottom (the user found the iOS default gap too big). */
const taskRowChrome = rowChrome(10);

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
}: TaskRowProps) {
  const { task, uid, depth, hasChildren, isCollapsed } = row;
  const completed = task.completed;

  const content = (
    <HStack
      alignment="firstTextBaseline"
      spacing={12}
      modifiers={[padding({ leading: depth * INDENT, vertical: 2 })]}
    >
      {onSelect ? (
        <Image systemName={selected ? 'checkmark.circle.fill' : 'circle'} size={22} color={actions.accent} />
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
          contentShape(shapes.rectangle()),
          ...(!titleAction && !isEditing && !actions.readOnly && !onSelect
            ? [onTapGesture(() => actions.startEditing(uid))]
            : []),
        ]}
      >
        {isEditing ? (
          <EditableTitle
            key={uid}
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
        ) : titleAction ? (
          <Button
            testID={`title-${uid}`}
            modifiers={[buttonStyle('plain'), accessibilityLabel(titleAction.label)]}
            onPress={titleAction.onPress}
          >
            <Text
              modifiers={[
                frame({ maxWidth: Infinity, alignment: 'leading' }),
                foregroundStyle(completed ? SECONDARY : 'primary'),
              ]}
            >
              {task.title || ' '}
            </Text>
          </Button>
        ) : (
          <Text
            testID={`title-${uid}`}
            modifiers={[
              frame({ maxWidth: Infinity, alignment: 'leading' }),
              contentShape(shapes.rectangle()),
              foregroundStyle(completed ? SECONDARY : 'primary'),
              animation(Animation.easeInOut({ duration: 0.25 }), completed),
            ]}
          >
            {task.title || ' '}
          </Text>
        )}
        <TaskRowDetails
          task={task}
          listName={listName}
          count={isCollapsed ? collapsedCount : undefined}
          selecting={!!onSelect}
        />
      </VStack>
      {!onSelect && (isEditing || actions.readOnly) && onInfo ? (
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

  if (onSelect)
    return (
      <Group modifiers={taskRowChrome}>
        <Button
          testID={'select-' + uid}
          modifiers={[
            buttonStyle('plain'),
            accessibilityLabel((selected ? 'Deselect ' : 'Select ') + task.title),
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
