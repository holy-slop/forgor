import { SuggestionChip, Text, useNativeState } from '@expo/ui/jetpack-compose';
import { fillMaxWidth, semantics, testID } from '@expo/ui/jetpack-compose/modifiers';
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { TitleField, type TitleFieldHandle, type TypedTitle } from '../../../modules/forgor-compose';
import { RETIRE_FALLBACK_MS } from '../../ui/fieldRetirement';
import { ZWSP } from '../../ui/returnKey';
import { TITLE_TEXT } from '../../ui/theme';
import { TitleLines, type LineEditor } from './titleLines';
import { type EditableTitleProps, useEditableTitle } from './useEditableTitle';

export type { EditableTitleProps } from './useEditableTitle';

/**
 * The in-place editor of the row being edited. Unlike on iOS, where every row has its own, this one stays
 * mounted and goes from row to row: the list passes the row as `editing` to its `ReorderableList`, renders
 * the editor only there, and doesn't key it by uid. So the field keeps the focus and the keyboard, and the
 * letters typed before JavaScript has made the next row are in it when the row comes.
 */
export const EditableTitle = memo(function EditableTitle(props: EditableTitleProps) {
  const { blocked, initialTitle, label, titleAbove, uid } = props;
  // Every row gets a line of its own. The field starts one by itself at Return, and counts the same way.
  const [row, setRow] = useState({ uid, line: 0, title: initialTitle });
  const current = row.uid === uid ? row : { uid, line: row.line + 1, title: initialTitle };
  if (current !== row) setRow(current);
  const { line, title } = current;
  const [hasFocus, setHasFocus] = useState(false);
  const [lines] = useState(() => new TitleLines(setHasFocus));
  // Asks once: a blocked editor must not take the focus later.
  const [autoFocus] = useState(() => !blocked?.());
  const field = useRef<TitleFieldHandle>(null);
  const typed = useNativeState<TypedTitle | null>(null);
  return (
    <>
      <TitleField
        ref={field}
        line={line}
        title={title}
        above={titleAbove}
        autoFocus={autoFocus}
        typed={typed}
        textStyle={TITLE_TEXT}
        onTitle={lines.receive}
        modifiers={[testID('title-input-' + uid), fillMaxWidth(), ...(label ? [semantics({ contentDescription: label })] : [])]}
      />
      <Row
        key={line}
        {...props}
        initialTitle={title}
        line={line}
        lines={lines}
        field={field}
        typed={typed}
        hasFocus={hasFocus}
        // The field has gone on to a next line, but the app stayed with this row: that one is this row's, too.
        onStay={last => setRow(now => now.line === line ? { uid, line: line + 1, title: last } : now)}
      />
    </>
  );
});

interface RowProps extends EditableTitleProps {
  line: number;
  lines: TitleLines;
  field: { current: TitleFieldHandle | null };
  typed: { value: TypedTitle | null };
  hasFocus: boolean;
  onStay(title: string): void;
}

/** What the native field holds for one row, as `useEditableTitle` wants it. */
const rowText = (field: RowProps['field'], typed: RowProps['typed'], lines: TitleLines, line: number, title: string) => ({
  get value() {
    return lines.read(line, typed.value) ?? title;
  },
  set value(next: string) {
    lines.wrote(line, next);
    field.current?.setTitle(line, next).catch(() => {});
  },
});

/** The rules for one row, and its date suggestion. */
function Row({ line, lines, field, typed, hasFocus, onStay, ...props }: RowProps) {
  const { uid, initialTitle } = props;
  const [text] = useState(() => rowText(field, typed, lines, line, initialTitle));
  const { attach, onLine, onBackspace, onFocusChange, onLateText, suggestion } = useEditableTitle(props, text, hasFocus);

  const [stays, setStays] = useState(false);
  const stay = useRef(onStay);
  useEffect(() => {
    if (!stays) return;
    const timer = setTimeout(() => stay.current(text.value), RETIRE_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [stays, text]);

  const editor: LineEditor = {
    change: title => onLine(title || ZWSP, false),
    submit: title => {
      onLine(title, true);
      setStays(true);
    },
    backspace: () => {
      onBackspace();
      setStays(true);
    },
    focus: onFocusChange,
    late: onLateText,
  };
  const latest = useRef(editor);
  useLayoutEffect(() => {
    latest.current = editor;
    stay.current = onStay;
  });
  // Both once per line, which is this row's key.
  const start = useRef(() => {
    attach({ blur: async () => { await field.current?.blur(); } });
    if (hasFocus) onFocusChange(true);
  });
  const open = useRef(() => lines.open(line, initialTitle, {
    change: title => latest.current.change(title),
    submit: title => latest.current.submit(title),
    backspace: () => latest.current.backspace(),
    focus: focused => latest.current.focus(focused),
    late: title => latest.current.late(title),
  }));
  const detach = useRef(attach);
  useLayoutEffect(() => { detach.current = attach; });
  useLayoutEffect(() => {
    start.current();
    return () => detach.current(null);
  }, []);
  // Not in a layout effect: the events that waited for this row act on the screen's list of rows, which
  // its own layout effect brings up to date, and that runs after this component's.
  useEffect(() => open.current(), []);

  if (!suggestion) return null;
  return (
    <SuggestionChip onClick={suggestion.accept} modifiers={[testID('suggest-due-' + uid)]}>
      <SuggestionChip.Label><Text>{suggestion.label}</Text></SuggestionChip.Label>
    </SuggestionChip>
  );
}
