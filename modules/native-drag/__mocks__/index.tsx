import { createElement, Fragment, useImperativeHandle, useState } from 'react';

import type { DragMove, DragRowsProps, EntryFieldProps, EntryFieldRef } from '..';

/*
 * For tests of screens: `jest.mock('<path to>/modules/native-drag')` is enough, Jest finds this file.
 *
 * - `dragContainer` and `dropZone` are the modifiers `{ dragContainer: options }` and
 *   `{ dropZone: collection }`, for a placeholder row `{ dropZone: collection, placeholder: true }`. Call the options' `onMove` for a drop.
 * - `endEditingOnTapOutside` is the modifier `{ endEditingOnTapOutside: true }`.
 * - `DragRows` is an element with its `collection`, the rows' `depths` and the keyed rows.
 * - `FlowRow` is an element with its props and children.
 * - `EntryField` is an element with its props and, as `handle`, `jest.fn`s for what its `ref` offers.
 */

export const dragContainer = (options: { onMove: (move: DragMove) => void; nesting?: boolean; enabled?: boolean }) =>
  ({ dragContainer: options });

export const dropZone = (collection: string, options: { placeholder?: boolean } = {}) => ({ dropZone: collection, ...options });

export const endEditingOnTapOutside = () => ({ endEditingOnTapOutside: true });

export function DragRows<T>({ collection, data, keyExtractor, depth, children }: DragRowsProps<T>) {
  return createElement('DragRows', { collection, depths: depth && data.map(depth) },
    data.map(item => createElement(Fragment, { key: keyExtractor(item) }, children({ item }))));
}

export const FlowRow = 'FlowRow';

export function EntryField({ ref, ...props }: EntryFieldProps) {
  const [handle] = useState<EntryFieldRef>(() => ({ clear: jest.fn(async () => {}), blur: jest.fn(async () => {}) }));
  useImperativeHandle(ref, () => handle, [handle]);
  return createElement('EntryField', { ...props, handle });
}
