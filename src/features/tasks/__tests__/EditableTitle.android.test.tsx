import { act } from 'react';
import { createRoot } from 'test-renderer';

import type { TitleEvent } from '../../../../modules/forgor-compose';
import { editingActivity } from '../../../ui/editingActivity';
import { EditableTitle } from '../EditableTitle';
import type { NativeField } from '../handoffTypes';
import type { EditableTitleProps } from '../useEditableTitle';

jest.mock('../../../../modules/forgor-compose');
jest.mock('@expo/ui/jetpack-compose', () => {
  const React = jest.requireActual('react');
  function SuggestionChip({ children, ...props }: any) {
    return React.createElement('SuggestionChip', props, children);
  }
  SuggestionChip.Label = ({ children }: any) => children;
  return {
    SuggestionChip,
    Text: 'Text',
    useNativeState: (initial: unknown) => React.useState(() => ({ value: initial }))[0],
  };
});

type Titles = Record<string, string>;

/**
 * One editor on a list that moves on as the app's does: Return stores the title and edits a new row (n1,
 * n2, …) or, on a blank row, ends editing; Backspace edits the row above.
 */
async function setup(uid: string, initial: Titles, props: Partial<EditableTitleProps> = {}) {
  const titles = { ...initial };
  const drafts = new Map<string, string>();
  const fields = new Map<string, NativeField>();
  const log: string[] = [];
  let editing: string | undefined = uid;
  let added = 0;
  const edited = () => editing === undefined ? undefined : { uid: editing, title: drafts.get(editing) ?? titles[editing] };
  const callbacks = {
    onSubmitTitle: jest.fn((id: string, title: string) => {
      log.push(`submit ${id} ${title}`);
      titles[id] = title;
      drafts.delete(id);
      editing = title ? 'n' + ++added : undefined;
      if (editing) titles[editing] = '';
      return edited();
    }),
    onBlurTitle: jest.fn((id: string, title: string, field?: NativeField) => {
      log.push(`blur ${id} ${title}`);
      if (id !== editing && title) titles[id] = title;
    }),
    onFocusTitle: jest.fn((id: string) => { log.push('focus ' + id); }),
    onBackspaceEmpty: jest.fn((id: string) => {
      log.push('backspace ' + id);
      const above = Object.keys(titles)[Object.keys(titles).indexOf(id) - 1];
      delete titles[id];
      editing = above;
      return edited();
    }),
    registerField: jest.fn((id: string, field: NativeField | null) => {
      if (field) fields.set(id, field);
      else fields.delete(id);
    }),
  };
  const root = createRoot();
  const render = () => root.render(editing === undefined ? <></> : (
    <EditableTitle uid={editing} initialTitle={drafts.get(editing) ?? titles[editing]} drafts={drafts}
      titleAbove={titles[Object.keys(titles)[Object.keys(titles).indexOf(editing) - 1]]} {...callbacks} {...props} />
  ));
  const show = () => act(async () => render());
  await show();
  const find = (type: string): any => root.container.queryAll(i => i.type === type)[0]?.props;
  const field = () => find('TitleField');
  type Sent = [line: number, kind: TitleEvent['kind'], added?: string, deleted?: number, move?: number];
  let n = 0;
  const event = ([line, kind, letters = '', deleted = 0, move = 0]: Sent): TitleEvent => ({ n: ++n, move, line, kind, deleted, added: letters });
  /** What the native field sends, all of it before the app gets to answer. */
  const events = async (...list: Sent[]) => {
    await act(async () => {
      const { onTitle } = field();
      for (const sent of list) onTitle(event(sent));
      render();
    });
  };
  return {
    ...callbacks, titles, drafts, fields, log, root, field, events, render,
    chip: () => find('SuggestionChip'),
    edit: (next: string) => { editing = next; render(); },
    /** What the native field has and hasn't sent yet, for JavaScript to read at any time. */
    holds: (...list: Sent[]) => { field().typed.value = list.map(event); },
  };
}

const testIDOf = (props: any) => props.modifiers.find((m: any) => m.$type === 'testID')?.testID;

test('it takes focus with its title, and carries its testID', async () => {
  const { field, root } = await setup('a', { a: 'Alpha' });
  expect(testIDOf(field())).toBe('title-input-a');
  expect(field()).toMatchObject({ autoFocus: true, move: 0, line: 0, used: 0, title: 'Alpha' });
  await act(async () => root.unmount());
});

test('a blocked editor does not take focus', async () => {
  const { field, root } = await setup('a', { a: 'Alpha' }, { blocked: () => true });
  expect(field().autoFocus).toBe(false);
  await act(async () => root.unmount());
});

test('focus and blur are reported with the field and its text, and count as editing', async () => {
  const { events, holds, fields, onBlurTitle, onFocusTitle, root } = await setup('a', { a: 'Alpha' });
  const handle = fields.get('a');
  await events([0, 'focus']);
  expect(onFocusTitle.mock.calls).toEqual([['a', handle]]);
  expect(editingActivity.getSnapshot()).toBe(1);
  holds([0, 'text', 'b']);
  await events([0, 'blur', 'b']);
  expect(onBlurTitle.mock.calls).toEqual([['a', 'Alphab', handle]]);
  expect(editingActivity.getSnapshot()).toBe(0);
  await act(async () => root.unmount());
});

test('Return submits the title and moves the same field on to the new row', async () => {
  const { events, field, fields, titles, log, root } = await setup('a', { a: '' });
  const { handle } = field();
  await events([0, 'focus'], [0, 'text', 'Milk'], [0, 'return', 'Milk']);
  expect(titles).toEqual({ a: 'Milk', n1: '' });
  // It never lost the focus, so nothing will say that it has it.
  expect(log).toEqual(['focus a', 'submit a Milk', 'focus n1']);
  expect(field().handle).toBe(handle);
  expect(field()).toMatchObject({ move: 0, line: 1, title: '', above: 'Milk' });
  expect(testIDOf(field())).toBe('title-input-n1');
  expect([...fields.keys()]).toEqual(['n1']);
  await act(async () => root.unmount());
});

test('"go" and "\\n" both arriving for one Return submit once', async () => {
  const { events, onSubmitTitle, titles, field, root } = await setup('a', { a: '' });
  await events([0, 'text', 'Milk'], [0, 'return', 'Milk'], [0, 'return', 'Milk']);
  expect(onSubmitTitle.mock.calls).toEqual([['a', 'Milk']]);
  // Also when the app has already moved on.
  await events([0, 'return', 'Milk']);
  expect(onSubmitTitle).toHaveBeenCalledTimes(1);
  expect(titles).toEqual({ a: 'Milk', n1: '' });
  expect(field().line).toBe(1);
  await act(async () => root.unmount());
});

test('text that arrives after a submit belongs to the new row', async () => {
  const { events, holds, drafts, fields, titles, root } = await setup('a', { a: '' });
  await events([0, 'text', 'Milk'], [0, 'return', 'Milk'], [1, 'text', 'e'], [1, 'text', 'eg']);
  expect(titles).toEqual({ a: 'Milk', n1: '' });
  expect(drafts.get('a')).toBeUndefined();
  expect(drafts.get('n1')).toBe('eg');
  holds([1, 'text', 'egg']);
  expect(fields.get('n1')!.current!()).toBe('egg');
  await act(async () => root.unmount());
});

test('whole words with their Returns make rows of their own at once, without waiting to be rendered', async () => {
  const { events, titles, drafts, onSubmitTitle, field, root } = await setup('a', { a: 'Milk' });
  await events([0, 'return'], [1, 'text', 'egg'], [1, 'return', 'egg'], [2, 'text', 'ham'], [2, 'return', 'ham'], [3, 'text', 'x']);
  expect(titles).toEqual({ a: 'Milk', n1: 'egg', n2: 'ham', n3: '' });
  expect(onSubmitTitle).toHaveBeenCalledTimes(3);
  expect(drafts.get('n3')).toBe('x');
  // The title the row has. The field puts what was typed on top.
  expect(field()).toMatchObject({ move: 0, line: 3, used: 0, title: '' });
  await act(async () => root.unmount());
});

test('Return on a blank row submits an empty title, and later letters have no row', async () => {
  const { events, onSubmitTitle, drafts, root } = await setup('a', { a: '' });
  await events([0, 'return'], [1, 'text', 'x'], [1, 'return', 'x'], [2, 'text', 'y']);
  expect(onSubmitTitle.mock.calls).toEqual([['a', '']]);
  expect(drafts.size).toBe(0);
  await act(async () => root.unmount());
});

test('Backspace on a blank row reports it once and moves the field to the row above', async () => {
  const { events, field, onBackspaceEmpty, titles, root } = await setup('b', { a: 'Alpha', b: '' });
  expect(field().above).toBe('Alpha');
  await events([0, 'text', '', 1]);
  expect(onBackspaceEmpty.mock.calls).toEqual([['b']]);
  expect(titles).toEqual({ a: 'Alpha' });
  expect(field()).toMatchObject({ move: 0, line: 0, used: 1, title: 'Alpha' });
  await act(async () => root.unmount());
});

test('letters deleted and typed right after that Backspace count in the title above, whatever the field took it for', async () => {
  const { events, holds, fields, titles, drafts, root } = await setup('b', { a: 'Alpha', b: '' });
  await events([0, 'text', '', 1], [0, 'text', '', 3], [0, 'text', 'x', 3]);
  expect(drafts.get('a')).toBe('Alpx');
  holds([0, 'text', 'xy', 3]);
  expect(fields.get('a')!.current!()).toBe('Alpxy');
  await events([0, 'return', 'xyz', 3]);
  expect(titles).toEqual({ a: 'Alpxyz', n1: '' });
  await act(async () => root.unmount());
});

test('deleting the last letter keeps the row; the next Backspace deletes it', async () => {
  const { events, drafts, onBackspaceEmpty, root } = await setup('a', { a: 'M' });
  await events([0, 'text', '', 1]);
  expect(onBackspaceEmpty).not.toHaveBeenCalled();
  expect(drafts.get('a')).toBe('');
  await events([0, 'text', '', 2]);
  expect(onBackspaceEmpty).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});

test('the last letters typed before a tap on another row are saved in the old one', async () => {
  const { events, holds, edit, field, fields, titles, onFocusTitle, root } = await setup('a', { a: 'Alpha', b: 'Beta' });
  await events([0, 'focus'], [0, 'text', 'b']);
  const handle = fields.get('a')!;
  holds([0, 'text', 'be']);
  expect(handle.current!()).toBe('Alphabe');
  await act(async () => edit('b'));
  // The app's own move, which can't be taken for a line the field has started.
  expect(field()).toMatchObject({ move: 1, line: 0, title: 'Beta' });
  expect(onFocusTitle).toHaveBeenLastCalledWith('b', fields.get('b'));
  expect(titles.a).toBe('Alphab');
  await events([0, 'text', 'bet'], [0, 'moved', 'bet']);
  expect(titles).toEqual({ a: 'Alphabet', b: 'Beta' });
  // The old field still answers for its own row, never with the text of the new one.
  holds([0, 'text', 'x', 0, 1]);
  expect(handle.current!()).toBe('Alphabet');
  expect(fields.get('b')!.current!()).toBe('Betax');
  await act(async () => root.unmount());
});

test('Return and letters that arrive after such a move still make their row', async () => {
  const { events, edit, field, titles, drafts, root } = await setup('a', { a: 'Alpha', b: 'Beta' });
  await act(async () => edit('b'));
  await events([0, 'return', 's'], [1, 'text', 'x']);
  expect(titles).toEqual({ a: 'Alphas', b: 'Beta', n1: '' });
  expect(drafts.get('n1')).toBe('x');
  // The app edits that row now. The field is in "b", so it has to be sent there.
  expect(field()).toMatchObject({ move: 2, line: 0, title: 'x' });
  await events([1, 'text', 'xy']);
  expect(field().handle.setTitle.mock.calls).toEqual([[2, 0, 0, 'xy']]);
  await act(async () => root.unmount());
});

test('a tap on the row that Return was pressed in is a move, too', async () => {
  const { field, edit, titles, root } = await setup('a', { a: 'Alpha' });
  await act(async () => {
    const { onTitle } = field();
    onTitle({ n: 101, move: 0, line: 0, kind: 'return', deleted: 0, added: '' });
    onTitle({ n: 102, move: 0, line: 1, kind: 'text', deleted: 0, added: 'x' });
    edit('a');
  });
  expect(field()).toMatchObject({ move: 1, line: 0, title: 'Alpha' });
  expect(titles).toEqual({ a: 'Alpha', n1: 'x' });
  await act(async () => root.unmount());
});

test('what the field has not reported yet is handed over when asked for, and at the end', async () => {
  const { field, fields, titles, drafts, onSubmitTitle, render, root } = await setup('a', { a: 'Alpha' });
  const late: TitleEvent[] = [
    { n: 1, move: 0, line: 0, kind: 'return', deleted: 0, added: 's' },
    { n: 2, move: 0, line: 1, kind: 'text', deleted: 0, added: 'x' },
  ];
  const { typed, onTitle } = field();
  typed.value = late;
  await act(async () => { fields.get('a')!.settle!(); render(); });
  expect(titles).toEqual({ a: 'Alphas', n1: '' });
  expect(drafts.get('n1')).toBe('x');
  // The events themselves come later, and change nothing.
  await act(async () => { late.forEach(event => onTitle(event)); render(); });
  expect(onSubmitTitle).toHaveBeenCalledTimes(1);
  typed.value = [{ n: 3, move: 0, line: 1, kind: 'return', deleted: 0, added: 'xy' }, { n: 4, move: 0, line: 2, kind: 'text', deleted: 0, added: 'z' }];
  await act(async () => root.unmount());
  expect(titles).toEqual({ a: 'Alphas', n1: 'xy', n2: '' });
  expect(drafts.get('n2')).toBe('z');
});

test('moving to another row never says that nothing is being edited', async () => {
  const { events, root } = await setup('a', { a: '' });
  await events([0, 'focus']);
  const counts: number[] = [];
  // As React reads it: once per change, after everything that happens in one go.
  const stop = editingActivity.subscribe(() => queueMicrotask(() => counts.push(editingActivity.getSnapshot())));
  await events([0, 'return', 'Milk']);
  stop();
  expect(editingActivity.getSnapshot()).toBe(1);
  expect(counts).not.toContain(0);
  await act(async () => root.unmount());
  expect(editingActivity.getSnapshot()).toBe(0);
});

test('losing the focus right after Return counts for the new row', async () => {
  const { events, log, root } = await setup('a', { a: '' });
  await events([0, 'focus'], [0, 'text', 'Milk'], [0, 'return', 'Milk'], [1, 'text', 'e'], [1, 'blur', 'e']);
  expect(log).toEqual(['focus a', 'submit a Milk', 'blur n1 e']);
  await act(async () => root.unmount());
});

test('a row that keeps the editor after Return gets the field back at once, with everything typed since', async () => {
  const blocked = jest.fn(() => false);
  const { events, field, onSubmitTitle, drafts, root } = await setup('a', { a: '' }, { blocked });
  await events([0, 'text', 'Milk']);
  blocked.mockReturnValue(true);
  await events([0, 'return', 'Milk']);
  blocked.mockReturnValue(false);
  await events([1, 'text', 's']);
  expect(onSubmitTitle).not.toHaveBeenCalled();
  expect(field()).toMatchObject({ line: 1, title: 'Milk' });
  expect(drafts.get('a')).toBe('Milks');
  await act(async () => root.unmount());
});

test('accepting a date suggestion takes the phrase out of the title', async () => {
  const onDue = jest.fn((_uid: string, _title: string, _due: string) => true);
  const { events, holds, field, chip, drafts, root } = await setup('a', { a: '' }, { onDue });
  expect(chip()).toBeUndefined();
  await events([0, 'text', 'Call Ben tomorrow']);
  holds([0, 'text', 'Call Ben tomorrow']);
  expect(testIDOf(chip())).toBe('suggest-due-a');
  await act(async () => chip().onClick());
  expect(onDue).toHaveBeenCalledWith('a', 'Call Ben', expect.any(String));
  expect(field().handle.setTitle.mock.calls).toEqual([[0, 0, 0, 'Call Ben']]);
  expect(drafts.get('a')).toBe('Call Ben');
  expect(chip()).toBeUndefined();
  // A suggestion for one row says nothing about the next.
  await events([0, 'text', 'Call Ben today'], [0, 'return', 'Call Ben today']);
  expect(chip()).toBeUndefined();
  await act(async () => root.unmount());
});

test('a date phrase typed before the row was there is suggested, too', async () => {
  const { events, chip, root } = await setup('a', { a: 'Alpha' }, { onDue: () => true });
  await events([0, 'return'], [1, 'text', 'Call Ben tomorrow']);
  expect(testIDOf(chip())).toBe('suggest-due-n1');
  await act(async () => root.unmount());
});
