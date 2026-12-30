import { fillMaxSize, testID } from '@expo/ui/jetpack-compose/modifiers';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { Keyboard } from 'react-native';

import { ReorderableList, type ReorderableListHandle } from '../../../../modules/forgor-compose';
import { applyFlatMove } from '../../../model';
import { useHeld } from '../../conflicts/useHeldItems';
import type { ListRow } from '../listLogic';
import { rowsAround } from '../rowsAround';
import { TaskRow } from '../TaskRow';
import type { RowActions } from '../useRowActions';
import type { ListRowsProps } from './rowsProps';

/** The rows around the reminders. No uid looks like that. */
type Item = ListRow | 'forgor:heading' | 'forgor:end';

const keyOf = (item: Item) => typeof item === 'string' ? item : item.uid;
const sectionOf = (item: Item) => typeof item === 'string' ? undefined : 'tasks';

/** The keyboard takes about this long to slide in, and the list gets lower with it. */
const KEYBOARD_MS = 350;

/** How soon after a key the list looks. Long enough to have drawn a new line or a date suggestion. */
const TYPED_MS = 100;

/**
 * Keeps the whole edited row in view, with its notes and date, when editing starts, when the keyboard is
 * up and while typing (`onType`): by itself the list follows only the caret, and not from far away.
 * Once the user has scrolled (`onUserScroll`), the list stays there until they type or edit another row.
 */
function useRevealed(uid: string | undefined) {
  const list = useRef<ReorderableListHandle>(null);
  const typed = useRef<() => void>(undefined);
  const [onType] = useState(() => () => typed.current?.());
  const isScrolled = useRef(false);
  const [onUserScroll] = useState(() => () => { isScrolled.current = true; });
  useEffect(() => {
    if (uid === undefined) return;
    isScrolled.current = false;
    const reveal = () => { if (!isScrolled.current) void list.current?.scrollToKey(uid); };
    let looking: ReturnType<typeof setTimeout> | undefined;
    typed.current = () => {
      isScrolled.current = false;
      looking ??= setTimeout(() => {
        looking = undefined;
        reveal();
      }, TYPED_MS);
    };
    reveal();
    let timer = setTimeout(reveal, KEYBOARD_MS);
    const shown = Keyboard.addListener('keyboardDidShow', () => {
      clearTimeout(timer);
      timer = setTimeout(reveal, KEYBOARD_MS);
    });
    return () => {
      clearTimeout(timer);
      clearTimeout(looking);
      typed.current = undefined;
      shown.remove();
    };
  }, [uid]);
  return { list, onType, onUserScroll };
}

/**
 * The functions of an object, the same ones for good, each calling its newest version. Screens make new ones
 * all the time, and with them every row would be drawn again after each key that changes a reminder.
 */
function useStableCalls<T extends object>(calls: T): T {
  const latest = useRef(calls);
  useLayoutEffect(() => { latest.current = calls; });
  const [stable] = useState(() => Object.fromEntries(Object.entries(calls).flatMap(([name, value]) => typeof value !== 'function' ? [] : [
    [name, (...args: unknown[]) => (latest.current as Record<string, (...args: unknown[]) => unknown>)[name](...args)],
  ])));
  return stable as T;
}

/**
 * The whole list of a list screen: the heading, one `TaskRow` per displayed row, with drag to reorder, and
 * what comes after them. Unlike on iOS it is the scrolling list itself.
 */
export function ListRowsSection({
  controller, shown, rows, targets, editable, reorderable, editingUid, actions, onInfo, selection, onSelect,
  heading, end, bottomInset, onFirstRowVisibleChange,
}: ListRowsProps & {
  heading: ReactElement;
  end: ReactElement;
  /** Kept free below the last row, and below a row scrolled into view, for the + button. */
  bottomInset: number;
  onFirstRowVisibleChange(visible: boolean): void;
}) {
  const held = useHeld();
  const uid = editable ? editingUid : undefined;
  const { list, onType, onUserScroll } = useRevealed(uid);
  const calls = useStableCalls({ ...actions, onInfo, onSelect });
  const { accent, readOnly, drafts } = actions;
  const rowActions = useMemo((): RowActions => ({ ...calls, accent, readOnly, drafts }), [calls, accent, readOnly, drafts]);
  const data = useMemo((): Item[] => ['forgor:heading', ...shown, 'forgor:end'], [shown]);
  const around = uid === undefined ? undefined : rowsAround(rows, controller.getSnapshot().ui, 'subtasks');
  return (
    <ReorderableList
      ref={list}
      data={data}
      keyExtractor={keyOf}
      sectionOf={sectionOf}
      editing={uid}
      estimatedItemSize={48}
      contentPadding={{ bottom: bottomInset }}
      onFirstRowVisibleChange={onFirstRowVisibleChange}
      onUserScroll={onUserScroll}
      modifiers={[testID('task-list'), fillMaxSize()]}
      onMove={editable && reorderable ? (from, to) => {
        const { tasks } = controller.getSnapshot().ui;
        // One off for the heading.
        const moved = applyFlatMove(tasks, rows, from - 1, to - 1, 'reparent');
        if (moved !== tasks) controller.dispatch({ type: 'setTasks', tasks: moved });
      } : undefined}
      renderItem={item => item === 'forgor:heading' ? heading : item === 'forgor:end' ? end : (
        <TaskRow
          row={item}
          isEditing={item.uid === uid}
          around={item.uid === uid ? around : undefined}
          onType={onType}
          canIndent={targets.has(item.uid)}
          actions={rowActions}
          onInfo={calls.onInfo}
          collapsedCount={item.collapsedCount}
          held={held.task(controller.listId, item.uid)}
          selected={selection?.has(item.uid)}
          onSelect={selection ? calls.onSelect : undefined}
        />
      )}
    />
  );
}
