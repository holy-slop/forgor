import { createElement, Fragment, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { useWindowDimensions } from 'react-native';

import { checkColors } from '../../../src/__tests__/helpers/nativeColors';
import type { AddEvent, AddFieldHandle, AddFieldProps } from '../src/AddField';
import type { DragAreaProps } from '../src/DragArea';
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
 * - `AddField` is an element with its props and, as `native`, an `AddKeyboard`: what its user does.
 * - `DragArea` is an element with its props: call `onMove({ id, collection, … })` for a drop.
 * - `SwipeRow` shows its content and, unless disabled, a `SwipeAction` element per action with the
 *   action's own fields (`testID`, `onPress`, …) and its `side`.
 * - `Sheet` shows its content while presented, inside a `Sheet` element whose `leave('swipe' | 'back' |
 *   'scrim')` does what the user's attempt to close it would.
 * - `is24HourFormat` is a `jest.fn` that says no.
 * - `useFontScale` is that of React Native's `useWindowDimensions`.
 * - `ClockField` is the real one, down to a `ClockFieldView` element.
 * - `ColorField` and `RefreshBox` are elements with their props.
 *
 * A colour the real view would throw for throws here too.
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
  checkColors('SwipeRow', { start, end });
  const show = (side: string, actions: SwipeAction[]) => enabled && actions.map(action =>
    createElement('SwipeAction', { key: side + action.id, side, ...action }));
  return createElement('SwipeRow', { startFullSwipe, endFullSwipe }, show('start', start), children, show('end', end));
}

export function TitleField({ ref, ...props }: TitleFieldProps) {
  const [handle] = useState<TitleFieldHandle>(() => ({ blur: jest.fn(async () => {}), setTitle: jest.fn(async () => {}) }));
  useImperativeHandle(ref, () => handle, [handle]);
  return createElement('TitleField', { ...props, handle });
}

/** The Android add field (AddLines.kt), as far as JavaScript can tell. */
export class AddKeyboard implements AddFieldHandle {
  /** What the user sees in the field. */
  text = '';
  /** Keeps the events until `deliver`, as when JavaScript is busy. */
  isStalled = false;
  /** Keeps the calls of `use` until `carryOut`. */
  isLate = false;
  props!: AddFieldProps;
  readonly blur = jest.fn(async () => {});
  private n = 0;
  private line = 0;
  private uses = 0;
  private left: AddEvent[] = [];
  private events: AddEvent[] = [];
  private calls: [number, string][] = [];

  /** Letters, Return for each line break, and Backspace for each `\b`. */
  type(keys: string) {
    for (const part of keys.split(/([\n\b])/).filter(Boolean)) {
      if (part === '\n') {
        const event = this.event(++this.n, 'return');
        this.left.push(event);
        this.line++;
        this.text = '';
        this.tell(event);
      } else {
        this.text = part === '\b' ? this.text.slice(0, -1) : this.text + part;
        this.tell(this.event(++this.n, 'text'));
      }
    }
  }

  focus(focused: boolean) {
    this.tell(this.event(++this.n, focused ? 'focus' : 'blur'));
  }

  deliver() {
    this.isStalled = false;
    for (const event of this.events.splice(0)) this.props.onAdd(event);
  }

  async use(line: number, text: string) {
    this.calls.push([line, text]);
    if (!this.isLate) this.carryOut();
  }

  carryOut() {
    for (const [line, text] of this.calls.splice(0)) {
      this.uses++;
      if (line === this.line && this.text.startsWith(text)) this.text = this.text.slice(text.length);
    }
    this.publish();
  }

  private event(n: number, kind: AddEvent['kind']): AddEvent {
    return { n, line: this.line, uses: this.uses, kind, text: this.text };
  }

  private publish() {
    if (this.props.typed) this.props.typed.value = [...this.left.filter(e => e.n > this.props.heard), this.event(this.n, 'text')];
  }

  private tell(event: AddEvent) {
    this.publish();
    if (this.isStalled) this.events.push(event);
    else this.props.onAdd(event);
  }
}

export function AddField({ ref, ...props }: AddFieldProps) {
  const [native] = useState(() => new AddKeyboard());
  // The props of the last render, as in the real one.
  useLayoutEffect(() => { native.props = props; });
  useImperativeHandle(ref, () => native, [native]);
  checkColors('AddField', props);
  return createElement('AddField', { ...props, native });
}

export function Sheet({ isPresented, onClose, onDismiss, containerColor, children }: SheetProps) {
  checkColors('Sheet', { containerColor });
  const { ask, onBack, handlers } = useSheetHandlers();
  // As in the real one, a new sheet each time.
  const [id, setId] = useState(0);
  const isThere = useRef(false);
  const dismissed = useRef(onDismiss);
  useEffect(() => { dismissed.current = onDismiss; });
  const finish = () => {
    if (!isThere.current) return;
    isThere.current = false;
    dismissed.current?.();
  };
  useEffect(() => {
    if (isPresented) isThere.current = true;
    else finish();
  }, [isPresented, id]);
  if (!isPresented) return null;
  // The user closed it: both are told before anything is drawn again.
  const hide = () => {
    onClose();
    finish();
    setId(n => n + 1);
  };
  const leave = (how: 'swipe' | 'back' | 'scrim') => ((how === 'back' ? onBack : undefined) ?? ask ?? hide)();
  return createElement('Sheet', { key: id, leave, blocked: ask !== undefined },
    createElement(SheetContext.Provider, { value: handlers }, children));
}

export function ColorField(props: { color: string; onChange(color: string): void }) {
  checkColors('ColorField', props);
  return createElement('ColorField', props);
}

export function DragArea(props: DragAreaProps) {
  return createElement('DragArea', props);
}

export function RefreshBox(props: RefreshBoxProps) {
  checkColors('RefreshBox', props);
  return createElement('RefreshBox', props);
}

export const is24HourFormat = jest.fn(() => false);
export const useFontScale = () => useWindowDimensions().fontScale;

export { ClockField } from '../src/ClockField';
export { Held } from '../src/Held';
export { useSheetBack, useSheetGuard } from '../src/sheetHandlers';
export {
  endEditingOnTapOutside, endFocusBelow, endFocusWithKeyboard, followTap, keepVisible, onFirstLine, spoken, spokenActions, steadyScroll, systemBarsPadding, turnedOff, unspoken,
} from '../src/modifiers';
