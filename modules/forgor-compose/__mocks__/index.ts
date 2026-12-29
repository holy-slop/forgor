import { createElement, Fragment, useImperativeHandle, useState } from 'react';

import type { ReorderableListProps } from '../src/ReorderableList';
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
 */

export function ReorderableList<T>({ ref, ...props }: ReorderableListProps<T>) {
  const [scrollToKey] = useState(() => jest.fn(async (_key: string) => {}));
  useImperativeHandle(ref, () => ({ scrollToKey }), [scrollToKey]);
  const { data, keyExtractor, renderItem, editing } = props;
  const keyOf = (item: T) => keyExtractor(item) === editing ? '\0edited' : keyExtractor(item);
  return createElement('ReorderableList', { ...props, scrollToKey }, data.map(item =>
    createElement(Fragment, { key: keyOf(item) }, renderItem(item))));
}

export function SwipeRow({ start = [], end = [], enabled = true, children }: SwipeRowProps) {
  const show = (side: string, actions: SwipeAction[]) => enabled && actions.map(action =>
    createElement('SwipeAction', { key: side + action.id, side, ...action }));
  return createElement('SwipeRow', null, show('start', start), children, show('end', end));
}

export function TitleField({ ref, ...props }: TitleFieldProps) {
  const [handle] = useState<TitleFieldHandle>(() => ({ blur: jest.fn(async () => {}), setTitle: jest.fn(async () => {}) }));
  useImperativeHandle(ref, () => handle, [handle]);
  return createElement('TitleField', { ...props, handle });
}

export { systemBarsPadding } from '../src/modifiers';
