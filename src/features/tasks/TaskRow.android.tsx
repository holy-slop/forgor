import { Column, Row, Text } from '@expo/ui/jetpack-compose';
import { clickable, fillMaxWidth, padding, semantics, testID, weight, type ModifierConfig } from '@expo/ui/jetpack-compose/modifiers';
import { memo, useSyncExternalStore } from 'react';

import { spoken, SwipeRow, type SwipeAction } from '../../../modules/forgor-compose';
import { isOverdue, localDayOf, type Task } from '../../model';
import { onForeground } from '../../platform/appState';
import { openLinkNatively } from '../../platform/openLinkNatively';
import { HeldMark } from '../../ui/components/HeldMark';
import { hourCycle } from '../../ui/hourCycle';
import { symbol } from '../../ui/symbols';
import { DELETE_COLOR, ROW_SIDE_INSET, useColors } from '../../ui/theme';
import { EditableTitle } from './EditableTitle';
import { INDENT, spokenDetails, type TaskRowProps } from './rowProps';
import type { RowsAround } from './rowsAround';
import { CompletionCircle, DisclosureChevron, InfoButton, ROW_END, ROW_GAP, SelectionCircle } from './TaskRowControls';
import { SMALL, TaskRowDetails } from './TaskRowDetails';

type Props = TaskRowProps & {
  /** Where Backspace leads from the row being edited (`rowsAround`). */
  around?: RowsAround;
  /** The user typed in the row being edited. */
  onType?: () => void;
};

/** What the clock says about a row's date. The words for it depend on nothing but the day. */
const clockOf = ({ due, completed }: Task) => {
  if (!due) return '';
  const now = new Date();
  return [localDayOf(now), hourCycle(), !completed && isOverdue(due, now)].join();
};

const shallowEqual = (a: object, b: object) => {
  const [left, right] = [a, b] as Record<string, unknown>[];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every(key => Object.is(left[key], right[key]));
};

/** The list makes new `row` objects for all reminders when one changes, and the row reads the clock (`clock`). */
const isSame = ({ row: a, ...before }: Props, { row: b, ...after }: Props) => shallowEqual(a, b) && shallowEqual(before, after);

/** Exactly as the editor shows it (`TITLE_TEXT`). */
const SHOWN_TITLE = { typography: 'bodyLarge' } as const;

/** Between the circle or the title and what is beside it. */
const TITLE_GAP = 6;

/** Indent and Outdent to the right, Delete to the left. Android's part of iOS's `TaskSwipeActions`. */
function swipeActions({ row: { uid, depth }, canIndent, actions }: Pick<TaskRowProps, 'row' | 'canIndent' | 'actions'>) {
  const start: SwipeAction[] = [];
  if (canIndent) {
    start.push({ id: 'indent', label: 'Indent', icon: symbol('increase.indent'), color: '#6E6E73', testID: 'indent-' + uid, onPress: () => actions.indent(uid) });
  }
  if (depth > 0) {
    start.push({ id: 'outdent', label: 'Outdent', icon: symbol('decrease.indent'), color: '#48484A', testID: 'outdent-' + uid, onPress: () => actions.outdent(uid) });
  }
  const end: SwipeAction[] = [
    { id: 'delete', label: 'Delete', icon: symbol('trash'), color: DELETE_COLOR, testID: 'delete-' + uid, onPress: () => actions.remove(uid) },
  ];
  return { start, end };
}

/**
 * One reminder: completion circle, title (a tap edits it), notes, date and tags, and the controls at the
 * end. The whole row can be swiped. It must be a row of a `ReorderableList`.
 *
 * The list can turn it into the row of another reminder (`ReorderableList`'s `editing`), so it keeps
 * nothing of its own, and the editor always has the same place in it.
 */
export function TaskRow(props: Props) {
  const { task } = props.row;
  // Asked at each change of the list, and when the app comes back, maybe on another day.
  const clock = useSyncExternalStore(onForeground, () => clockOf(task));
  return <DrawnRow {...props} clock={clock} />;
}

const DrawnRow = memo(function DrawnRow({
  row, isEditing, around, onType, canIndent, actions, onInfo, listName, titleAction, collapsedCount, selected, onSelect, held,
}: Props & { clock: string }) {
  const { onSurface, onSurfaceVariant } = useColors();
  const { task, uid, depth, hasChildren, isCollapsed } = row;
  const { completed, url } = task;
  const count = isCollapsed ? collapsedCount : undefined;

  const press = titleAction ?? (!actions.readOnly && !onSelect
    ? { label: 'Edit ' + (task.title || 'reminder'), onPress: () => actions.startEditing(uid) }
    : undefined);
  const hasLink = !!url && !onSelect && /^https?:\/\//i.test(url);
  const isLast = !hasLink && !listName;
  const hasChevron = hasChildren && !onSelect;
  const titleModifiers: ModifierConfig[] = isEditing ? [] : [
    testID('title-' + uid),
    ...(press ? [
      semantics({ contentDescription: press.label }), spoken({ button: true, state: spokenDetails(task, count) }),
      clickable(press.onPress, { indication: false }),
    ] : []),
  ];

  const content = (
    <Row verticalAlignment="top" modifiers={[
      fillMaxWidth(),
      ...(onSelect ? [
        testID('select-' + uid), semantics({ contentDescription: task.title || 'Reminder' }), spoken({ button: true, selected: !!selected }),
        clickable(() => onSelect(uid)),
      ] : []),
      padding(depth * INDENT, 0, ROW_END, 0),
    ]}>
      {onSelect ? <SelectionCircle selected={selected} color={actions.accent} /> : (
        <CompletionCircle uid={uid} title={task.title} completed={completed} color={actions.accent}
          onToggle={() => actions.toggleCompleted(uid, !completed)} />
      )}
      <Column modifiers={[weight(1)]}>
        <Column modifiers={[...titleModifiers, fillMaxWidth(), padding(TITLE_GAP, ROW_GAP, TITLE_GAP, isLast ? ROW_GAP : 0)]}>
          {isEditing ? (
            <EditableTitle
              label={task.title ? 'Title' : 'New reminder'}
              around={around}
              onType={onType}
              uid={uid}
              initialTitle={actions.drafts.get(uid) ?? task.title}
              drafts={actions.drafts}
              blocked={actions.blocked}
              registerField={actions.registerField}
              onDue={actions.acceptDue}
              onSubmitTitle={actions.submitTitle}
              onBlurTitle={actions.blurTitle}
              onFocusTitle={actions.focusTitle}
              onBackspaceEmpty={actions.backspaceEmpty}
            />
          ) : (
            <Text color={completed ? onSurfaceVariant : onSurface} style={SHOWN_TITLE}>{task.title || ' '}</Text>
          )}
          <TaskRowDetails task={task} count={count} />
        </Column>
        {hasLink ? (
          <Text color={actions.accent} maxLines={1} overflow="ellipsis" style={SMALL} modifiers={[
            testID('url-' + uid), semantics({ contentDescription: 'Open ' + url }), spoken({ button: true }),
            clickable(() => void openLinkNatively(url)), padding(TITLE_GAP, 2, TITLE_GAP, listName ? 2 : ROW_GAP),
          ]}>
            {url}
          </Text>
        ) : null}
        {listName ? (
          <Text color={onSurfaceVariant} style={SMALL} modifiers={[padding(TITLE_GAP, 0, TITLE_GAP, ROW_GAP)]}>{listName}</Text>
        ) : null}
      </Column>
      {!onSelect && (isEditing || actions.readOnly) && onInfo ? (
        <InfoButton uid={uid} title={task.title} color={actions.accent} onPress={() => onInfo(uid)} />
      ) : null}
      {held ? <Column modifiers={[padding(TITLE_GAP, ROW_GAP, hasChevron ? 0 : ROW_SIDE_INSET - ROW_END, 0)]}><HeldMark kind="task" id={uid} /></Column> : null}
      {onSelect ? null : (
        <DisclosureChevron uid={uid} title={task.title} hasChildren={hasChildren} isCollapsed={isCollapsed}
          onToggle={() => actions.toggleCollapsed(uid)} />
      )}
    </Row>
  );
  // Always inside a `SwipeRow`: another parent would mount the row anew, and its field with it.
  return (
    <SwipeRow {...swipeActions({ row, canIndent, actions })} endFullSwipe enabled={!onSelect && !actions.readOnly}>
      {content}
    </SwipeRow>
  );
}, isSame);
