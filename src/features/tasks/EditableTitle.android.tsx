import { SuggestionChip, Text, useNativeState } from '@expo/ui/jetpack-compose';
import { fillMaxWidth, semantics, testID } from '@expo/ui/jetpack-compose/modifiers';
import { memo, useLayoutEffect, useReducer, useRef, useState } from 'react';

import { TitleField, type TitleEvent, type TitleFieldHandle } from '../../../modules/forgor-compose';
import { ZWSP } from '../../ui/returnKey';
import { TITLE_TEXT } from '../../ui/theme';
import { rowsAround } from './rowsAround';
import { TitleLines, type TitleRow } from './titleLines';
import { type EditableTitleProps, useEditableTitle } from './useEditableTitle';

export type { EditableTitleProps } from './useEditableTitle';

/** Nothing known. */
const ALONE = rowsAround([], {}, 'row');

/**
 * The in-place editor of the row being edited. Unlike on iOS, where every row has its own, this one stays
 * mounted and goes from row to row: the list passes the row as `editing` to its `ReorderableList`, renders
 * the editor only there, and doesn't key it by uid. So the field keeps the focus and the keyboard, and the
 * letters typed before JavaScript has made the next row are in it when the row comes.
 */
export const EditableTitle = memo(function EditableTitle(props: EditableTitleProps) {
  const { around = ALONE, blocked, drafts, initialTitle, label, onAskDelete, onBackspaceEmpty, onBlurTitle, onFocusTitle, onSubmitTitle, uid } = props;
  // `lines` knows the row at once, but it must not be rendered before the app's own `uid` for it. So no
  // `useSyncExternalStore` here, which would be the first to render.
  const [, update] = useReducer((count: number) => count + 1, 0);
  const [lines] = useState(() => new TitleLines(update));
  const { hasFocus } = lines;
  const row = lines.rowOf(drafts, uid, initialTitle);
  // Asks once: a blocked editor must not take the focus later.
  const [autoFocus] = useState(() => !blocked?.());
  const field = useRef<TitleFieldHandle>(null);
  const typed = useNativeState<TitleEvent[] | null>(null);
  const write = (to: TitleRow, title: string) => {
    field.current?.setTitle(to.move, to.line, title).catch(() => {});
  };
  useLayoutEffect(() => {
    lines.connect(drafts, {
      change: (id, title) => { if (!blocked?.()) drafts.set(id, title); },
      submit: (id, title) => {
        if (blocked?.()) return { uid: id, title };
        drafts.set(id, title);
        return onSubmitTitle(id, title, true);
      },
      backspace: (id, to) => {
        if (blocked?.()) return { uid: id, title: '' };
        drafts.set(id, '');
        return onBackspaceEmpty(id, to);
      },
      ask: (id, n) => {
        // Not once the user has typed on.
        const isLast = (typed.value?.at(-1)?.n ?? n) === n;
        if (isLast && !blocked?.()) onAskDelete?.(id);
      },
      focus: id => onFocusTitle(id),
      leave: (id, title) => onBlurTitle(id, title),
      write,
    });
    lines.enter(row);
  });
  useLayoutEffect(() => () => lines.settle(typed.value), [lines, typed]);
  return (
    <>
      <TitleField
        ref={field}
        move={row.move}
        line={row.line}
        uid={uid}
        title={row.title}
        above={around.above}
        next={around.next}
        kept={around.kept}
        stored={around.stored}
        isKept={around.isKept}
        asks={!!onAskDelete}
        autoFocus={autoFocus}
        typed={typed}
        textStyle={TITLE_TEXT}
        onTitle={lines.receive}
        modifiers={[testID('title-input-' + uid), fillMaxWidth(), ...(label ? [semantics({ contentDescription: label })] : [])]}
      />
      <Row
        key={row.id}
        {...props}
        initialTitle={row.title}
        row={row}
        lines={lines}
        field={field}
        typed={typed}
        write={write}
        hasFocus={hasFocus}
      />
    </>
  );
});

interface RowProps extends EditableTitleProps {
  row: TitleRow;
  lines: TitleLines;
  field: { current: TitleFieldHandle | null };
  typed: { value: TitleEvent[] | null };
  write(row: TitleRow, title: string): void;
  hasFocus: boolean;
}

/** What the native field holds for one row, as `useEditableTitle` wants it. */
const rowText = ({ row, lines, typed, write }: RowProps) => ({
  get value() {
    return lines.read(row, typed.value);
  },
  set value(title: string) {
    row.last = title;
    write(row, title);
  },
});

/** The rules for one row, and its date suggestion. */
function Row(props: RowProps) {
  const { uid, row, lines, field, typed, hasFocus } = props;
  const [text] = useState(() => rowText(props));
  const { attach, onLine, onFocusChange, suggestion } = useEditableTitle(props, text, { hasFocus });

  const editor = {
    change: (title: string) => {
      onLine(title || ZWSP, false);
      props.onType?.();
    },
    focus: onFocusChange,
  };
  const latest = useRef({ ...editor, attach });
  useLayoutEffect(() => { latest.current = { ...editor, attach }; });
  // Once per row, which is this component's key.
  const start = useRef(() => {
    attach({ blur: async () => { await field.current?.blur(); }, settle: () => lines.settle(typed.value) });
    if (hasFocus) onFocusChange(true);
    lines.attach(row, {
      change: title => latest.current.change(title),
      focus: focused => latest.current.focus(focused),
    });
  });
  useLayoutEffect(() => {
    start.current();
    return () => latest.current.attach(null);
  }, []);

  if (!suggestion) return null;
  return (
    <SuggestionChip onClick={suggestion.accept} modifiers={[testID('suggest-due-' + uid)]}>
      <SuggestionChip.Label><Text>{suggestion.label}</Text></SuggestionChip.Label>
    </SuggestionChip>
  );
}
