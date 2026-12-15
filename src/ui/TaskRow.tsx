import {
  Button,
  ContextMenu,
  Group,
  HStack,
  Image,
  Spacer,
  SwipeActions,
  Text,
  VStack,
} from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  Animation,
  animation,
  buttonStyle,
  contentShape,
  contentTransition,
  font,
  foregroundStyle,
  frame,
  lineLimit,
  listRowInsets,
  listRowSeparator,
  listRowSeparatorTint,
  onTapGesture,
  padding,
  rotationEffect,
  shapes,
  tint,
} from '@expo/ui/swift-ui/modifiers';
import { memo } from 'react';

import { taskDraggable, taskDropTarget } from '../../modules/ui-extras';
import { dueDate, isAllDay, isOverdue, type VisibleRow } from '../model';
import { EditableTitle } from './EditableTitle';

export const INDENT = 30;
export const ACCENT = '#007AFF';

/** Left/right inset of list rows; the heading row uses the same so they line up. */
export const ROW_SIDE_INSET = 16;

/**
 * No lines anywhere in the list (Reminders has none). `listRowSeparator('hidden')` hides the
 * lines between rows; the clear tint also hides the line a plain list draws above its first row,
 * which `@expo/ui` has no `listSectionSeparator` for. The insets make rows tighter than the
 * iOS 26 default (about 60 pt for a one-line row).
 */
const rowChrome = [
  listRowSeparator('hidden'),
  listRowSeparatorTint('clear'),
  listRowInsets({ top: 10, bottom: 10, leading: ROW_SIDE_INSET, trailing: ROW_SIDE_INSET }),
];

export interface RowActions {
  toggleCompleted: (uid: string, completed: boolean) => void;
  toggleFlag: (uid: string) => void;
  toggleCollapsed: (uid: string) => void;
  remove: (uid: string) => void;
  startEditing: (uid: string) => void;
  indent: (uid: string) => void;
  outdent: (uid: string) => void;
  submitTitle: (uid: string, title: string) => void;
  blurTitle: (uid: string, title: string) => void;
  focusTitle: (uid: string) => void;
  /** Backspace in an empty title: delete the row, continue editing the previous one. */
  backspaceEmpty: (uid: string) => void;
  /** The list's colour: filled completion circle (Reminders uses the list colour). */
  accent: string;
  /** Wrap rows in a ContextMenu (it claims the long-press, which blocks List drag-to-reorder). */
  contextMenu: boolean;
  /** Drop `dragged` onto `target`: it becomes target's last subtask (custom Swift modifier). */
  nest: (dragged: string, target: string) => void;
  /** When true, rows use the custom draggable/dropDestination modifiers. */
  nestMode: boolean;
  /** Put the cursor at the end of the title when editing starts (`TextField.setSelection`). */
  cursorAtEnd: boolean;
  /** Read-only list (anything but the test list): no swipe actions. */
  readOnly: boolean;
  drafts: Map<string, string>;
}

interface TaskRowProps {
  row: VisibleRow;
  isEditing: boolean;
  /** A visible sibling sits above this row, so swipe "Indent" can nest it there. */
  canIndent: boolean;
  actions: RowActions;
}

function formatDue(due: string): string {
  const d = dueDate(due);
  const day = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return isAllDay(due) ? day : `${day}, ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
}

/**
 * One Reminders-style row: completion circle, title (tap to edit), optional notes/due line,
 * flag, disclosure chevron. Swipe actions and the context menu wrap the whole row.
 */
export const TaskRow = memo(function TaskRow({ row, isEditing, canIndent, actions }: TaskRowProps) {
  const { task, uid, depth, hasChildren, isCollapsed } = row;
  const flagged = task.priority > 0;
  const completed = task.completed;

  const content = (
    <HStack
      alignment="firstTextBaseline"
      spacing={12}
      modifiers={[
        padding({ leading: depth * INDENT, vertical: 2 }),
        ...(actions.nestMode
          ? [
              taskDraggable(uid),
              taskDropTarget(uid, (e) => actions.nest(e.dragged, e.target)),
            ]
          : []),
      ]}>
      <Button
        testID={`check-${uid}`}
        onPress={() => actions.toggleCompleted(uid, !completed)}
        // VoiceOver would otherwise read the SF Symbol name ("Circle").
        modifiers={[
          buttonStyle('borderless'),
          accessibilityLabel(completed ? `Mark “${task.title}” as not completed` : `Complete “${task.title}”`),
        ]}>
        <Image
          systemName={completed ? 'largecircle.fill.circle' : 'circle'}
          size={22}
          color={completed ? actions.accent : '#C7C7CC'}
          modifiers={[
            contentTransition('symbolEffect', {
              symbolEffect: { effect: 'replace', direction: 'downUp' },
            }),
            animation(Animation.snappy(), completed),
          ]}
        />
      </Button>
      <VStack
        alignment="leading"
        spacing={2}
        modifiers={[
          frame({ maxWidth: Infinity, alignment: 'leading' }),
          contentShape(shapes.rectangle()),
          ...(isEditing ? [] : [onTapGesture(() => actions.startEditing(uid))]),
        ]}>
        {isEditing ? (
          <EditableTitle
            key={uid}
            uid={uid}
            initialTitle={actions.drafts.get(uid) ?? task.title}
            drafts={actions.drafts}
            onSubmitTitle={actions.submitTitle}
            onBlurTitle={actions.blurTitle}
            onFocusTitle={actions.focusTitle}
            onBackspaceEmpty={actions.backspaceEmpty}
            cursorAtEnd={actions.cursorAtEnd}
          />
        ) : (
          <Text
            testID={`title-${uid}`}
            modifiers={[
              foregroundStyle(
                completed ? { type: 'hierarchical', style: 'secondary' } : 'primary'
              ),
              animation(Animation.easeInOut({ duration: 0.25 }), completed),
            ]}>
            {task.title || ' '}
          </Text>
        )}
        {task.notes ? (
          <Text
            modifiers={[
              font({ size: 15 }),
              foregroundStyle({ type: 'hierarchical', style: 'secondary' }),
              lineLimit(1),
            ]}>
            {task.notes}
          </Text>
        ) : null}
        {task.due ? (
          <Text
            modifiers={[
              font({ size: 15 }),
              // Reminders: red only when overdue. Evaluated at render; a list left open over
              // midnight updates on its next render.
              foregroundStyle(
                !completed && isOverdue(task.due, new Date())
                  ? 'red'
                  : { type: 'hierarchical', style: 'secondary' }
              ),
            ]}>
            {formatDue(task.due)}
          </Text>
        ) : null}
      </VStack>
      {flagged ? <Image systemName="flag.fill" size={14} color="#FF9500" /> : null}
      {hasChildren ? (
        <Button
          testID={`disclosure-${uid}`}
          onPress={() => actions.toggleCollapsed(uid)}
          modifiers={[
            buttonStyle('borderless'),
            accessibilityLabel(isCollapsed ? `Show subtasks of “${task.title}”` : `Hide subtasks of “${task.title}”`),
          ]}>
          <Image
            systemName="chevron.right"
            size={14}
            color="#8E8E93"
            modifiers={[
              rotationEffect(isCollapsed ? 0 : 90),
              animation(Animation.snappy(), isCollapsed),
              frame({ width: 28, height: 28 }),
            ]}
          />
        </Button>
      ) : (
        <Spacer modifiers={[frame({ width: 0 })]} />
      )}
    </HStack>
  );

  if (actions.readOnly) return <Group modifiers={rowChrome}>{content}</Group>;

  // No testID on the row container: SwiftUI propagates an outer accessibilityIdentifier to
  // every element inside it, which would hide the title-/check-/disclosure- ids below.
  return (
    <SwipeActions modifiers={rowChrome}>
      {actions.contextMenu ? (
        <ContextMenu>
          <ContextMenu.Items>
            <Button
              label="Indent"
              systemImage="increase.indent"
              onPress={() => actions.indent(uid)}
            />
            <Button
              label="Outdent"
              systemImage="decrease.indent"
              onPress={() => actions.outdent(uid)}
            />
            <Button
              label={flagged ? 'Unflag' : 'Flag'}
              systemImage={flagged ? 'flag.slash' : 'flag'}
              onPress={() => actions.toggleFlag(uid)}
            />
            <Button
              label="Delete"
              systemImage="trash"
              role="destructive"
              onPress={() => actions.remove(uid)}
            />
          </ContextMenu.Items>
          <ContextMenu.Trigger>{content}</ContextMenu.Trigger>
        </ContextMenu>
      ) : (
        content
      )}

      {canIndent || depth > 0 ? (
        // Swipe right, like Reminders. No full swipe: a long swipe should not re-nest a task.
        <SwipeActions.Actions edge="leading" allowsFullSwipe={false}>
          {canIndent ? (
            <Button
              label="Indent"
              systemImage="increase.indent"
              onPress={() => actions.indent(uid)}
              modifiers={[tint('#8E8E93')]}
            />
          ) : null}
          {depth > 0 ? (
            <Button
              label="Outdent"
              systemImage="decrease.indent"
              onPress={() => actions.outdent(uid)}
              modifiers={[tint('#636366')]}
            />
          ) : null}
        </SwipeActions.Actions>
      ) : null}
      <SwipeActions.Actions edge="trailing" allowsFullSwipe>
        <Button
          label="Delete"
          systemImage="trash"
          role="destructive"
          onPress={() => actions.remove(uid)}
        />
        <Button
          label={flagged ? 'Unflag' : 'Flag'}
          systemImage={flagged ? 'flag.slash.fill' : 'flag.fill'}
          onPress={() => actions.toggleFlag(uid)}
          modifiers={[tint('#FF9500')]}
        />
      </SwipeActions.Actions>
    </SwipeActions>
  );
});
