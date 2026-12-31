import { createElement, Fragment, useEffect, useImperativeHandle, useRef, useState } from 'react';

import type { RefreshBoxProps } from '../src/RefreshBox';
import type { ReorderableListProps } from '../src/ReorderableList';
import type { SheetProps } from '../src/Sheet';
import { SheetContext, useSheetHandlers } from '../src/sheetHandlers';
import type { TitleFieldHandle, TitleFieldProps } from '../src/TitleField';
import type { SwipeAction, SwipeRowProps } from '../src/SwipeRow';

/*
 * For tests of screens: `jest.mock('<path to>/modules/forgor-compose')` is enough, Jest finds this file.
 *
 * - `ReorderableList` shows every row, inside a `ReorderableList` element with the props the screen
 *   passed (call `onMove(from, to)` for a drop) and `scrollToKey`, a `jest.fn`.
 *   The row named by `editing` keeps its elements when that names another row, as in the real one.
 * - `TitleField` is an element with its props and, as `handle`, `jest.fn`s for what its `ref` offers.
 * - `SwipeRow` shows its content and, unless disabled, a `SwipeAction` element per action with the
 *   action's own fields (`testID`, `onPress`, …) and its `side`.
 * - `Sheet` shows its content while presented, inside a `Sheet` element whose `leave('swipe' | 'back' |
 *   'scrim')` does what the user's attempt to close it would.
 * - `is24HourFormat` is a `jest.fn` that says no.
 * - `ClockField` is the real one, down to a `ClockFieldView` element.
 * - `ColorField` and `RefreshBox` are elements with their props.
 */

export function ReorderableList<T>({ ref, ...props }: ReorderableListProps<T>) {
  const [scrollToKey] = useState(() => jest.fn(async (_key: string) => {}));
  useImperativeHandle(ref, () => ({ scrollToKey }), [scrollToKey]);
  const { data, keyExtractor, renderItem, editing } = props;
  const keyOf = (item: T) => keyExtractor(item) === editing ? '\0edited' : keyExtractor(item);
  return createElement('ReorderableList', { ...props, scrollToKey }, data.map(item =>
    createElement(Fragment, { key: keyOf(item) }, renderItem(item))));
}

export function SwipeRow({ start = [], end = [], startFullSwipe = false, endFullSwipe = false, enabled = true, children }: SwipeRowProps) {
  const show = (side: string, actions: SwipeAction[]) => enabled && actions.map(action =>
    createElement('SwipeAction', { key: side + action.id, side, ...action }));
  return createElement('SwipeRow', { startFullSwipe, endFullSwipe }, show('start', start), children, show('end', end));
}

export function TitleField({ ref, ...props }: TitleFieldProps) {
  const [handle] = useState<TitleFieldHandle>(() => ({ blur: jest.fn(async () => {}), setTitle: jest.fn(async () => {}) }));
  useImperativeHandle(ref, () => handle, [handle]);
  return createElement('TitleField', { ...props, handle });
}

export function Sheet({ isPresented, onClose, onDismiss, children }: SheetProps) {
  const { ask, onBack, handlers } = useSheetHandlers();
  const wasPresented = useRef(false);
  const dismissed = useRef(onDismiss);
  useEffect(() => { dismissed.current = onDismiss; });
  useEffect(() => {
    if (wasPresented.current && !isPresented) dismissed.current?.();
    wasPresented.current = isPresented;
  }, [isPresented]);
  if (!isPresented) return null;
  const leave = (how: 'swipe' | 'back' | 'scrim') => ((how === 'back' ? onBack : undefined) ?? ask ?? onClose)();
  return createElement('Sheet', { leave, blocked: ask !== undefined },
    createElement(SheetContext.Provider, { value: handlers }, children));
}

export const ColorField = 'ColorField';

export function RefreshBox(props: RefreshBoxProps) {
  return createElement('RefreshBox', props);
}

export const is24HourFormat = jest.fn(() => false);

export { ClockField } from '../src/ClockField';
export { Held } from '../src/Held';
export { useSheetBack, useSheetGuard } from '../src/sheetHandlers';
export {
  endFocusBelow, endFocusWithKeyboard, followTap, keepVisible, onFirstLine, spoken, spokenActions, steadyScroll, systemBarsPadding, turnedOff,
} from '../src/modifiers';
