import { act, useLayoutEffect } from 'react';
import { createRoot } from 'test-renderer';

import type { TitleEvent, TypedTitle } from '../../../../modules/forgor-compose';
import { editingActivity } from '../../../ui/editingActivity';
import { RETIRE_FALLBACK_MS } from '../../../ui/fieldRetirement';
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
  const callbacks = {
    onSubmitTitle: jest.fn((id: string, title: string) => {
      log.push(`submit ${id} ${title}`);
      titles[id] = title;
      drafts.delete(id);
      editing = title ? 'n' + ++added : undefined;
      if (editing) titles[editing] = '';
    }),
    onBlurTitle: jest.fn((id: string, title: string, field?: NativeField) => {
      log.push(`blur ${id} ${title}`);
      if (field && fields.get(id) !== field && title) titles[id] = title;
    }),
    onFocusTitle: jest.fn((id: string) => { log.push('focus ' + id); }),
    onBackspaceEmpty: jest.fn((id: string) => {
      log.push('backspace ' + id);
      const above = Object.keys(titles)[Object.keys(titles).indexOf(id) - 1];
      if (!above) return;
      delete titles[id];
      editing = above;
    }),
    registerField: jest.fn((id: string, field: NativeField | null) => {
      if (field) fields.set(id, field);
      else fields.delete(id);
    }),
  };
  const root = createRoot();
  const show = () => act(async () => root.render(editing === undefined ? <></> : (
    <EditableTitle uid={editing} initialTitle={drafts.get(editing) ?? titles[editing]} drafts={drafts}
      titleAbove={titles[Object.keys(titles)[Object.keys(titles).indexOf(editing) - 1]]} {...callbacks} {...props} />
  )));
  await show();
  const find = (type: string): any => root.container.queryAll(i => i.type === type)[0]?.props;
  const field = () => find('TitleField');
  /** What the native field sends, all of it before the app gets to answer. */
  const events = async (...list: [line: number, kind: TitleEvent['kind'], text?: string, base?: string][]) => {
    await act(async () => {
      const { onTitle } = field();
      for (const [line, kind, text = '', base = ''] of list) onTitle({ line, kind, base, text });
    });
    await show();
  };
  return {
    ...callbacks, titles, drafts, fields, log, root, field, events, show,
    chip: () => find('SuggestionChip'),
    edit: (next: string) => { editing = next; return show(); },
    /** What the native field holds, for JavaScript to read at any time. */
    holds: (typed: TypedTitle) => { field().typed.value = typed; },
  };
}

const testIDOf = (props: any) => props.modifiers.find((m: any) => m.$type === 'testID')?.testID;

test('it takes focus with its title, and carries its testID', async () => {
  const { field, root } = await setup('a', { a: 'Alpha' });
  expect(testIDOf(field())).toBe('title-input-a');
  expect(field()).toMatchObject({ autoFocus: true, line: 0, title: 'Alpha' });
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
  await events([0, 'focus', 'Alpha', 'Alpha']);
  expect(onFocusTitle.mock.calls).toEqual([['a', handle]]);
  expect(editingActivity.getSnapshot()).toBe(1);
  holds({ line: 0, base: 'Alpha', text: 'Alphab' });
  await events([0, 'blur', 'Alphab', 'Alpha']);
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
  expect(field()).toMatchObject({ line: 1, title: '', above: 'Milk' });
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
  holds({ line: 1, base: '', text: 'egg' });
  expect(fields.get('n1')!.current!()).toBe('egg');
  await act(async () => root.unmount());
});

test('a whole word and its Return that arrive before the new row does make a row of their own', async () => {
  const { events, show, titles, drafts, onSubmitTitle, root } = await setup('a', { a: 'Milk' });
  await events([0, 'return', 'Milk', 'Milk'], [1, 'text', 'egg'], [1, 'return', 'egg'], [2, 'text', 'ham'], [2, 'return', 'ham'], [3, 'text', 'x']);
  // One row at a time, as the app makes them.
  expect(titles).toEqual({ a: 'Milk', n1: 'egg', n2: '' });
  await show();
  expect(titles).toEqual({ a: 'Milk', n1: 'egg', n2: 'ham', n3: '' });
  expect(onSubmitTitle).toHaveBeenCalledTimes(3);
  await show();
  expect(drafts.get('n3')).toBe('x');
  await act(async () => root.unmount());
});

test('waiting events reach the app only once the screen knows the new row', async () => {
  // As the screens do it: event handlers read the rows from a ref that a layout effect fills.
  const known: { uid?: string } = {};
  const seen: string[] = [];
  function Screen({ uid }: { uid: string }) {
    useLayoutEffect(() => { known.uid = uid; }, [uid]);
    return (
      <EditableTitle uid={uid} initialTitle="" drafts={new Map()} onSubmitTitle={() => {}} onBlurTitle={() => {}}
        onFocusTitle={() => {}} onBackspaceEmpty={id => { seen.push(`${id}, screen knows ${known.uid}`); }} />
    );
  }
  const root = createRoot();
  await act(async () => root.render(<Screen uid="a" />));
  const field: any = root.container.queryAll(i => i.type === 'TitleField')[0].props;
  await act(async () => {
    field.onTitle({ line: 0, kind: 'return', base: '', text: 'Milk' });
    field.onTitle({ line: 1, kind: 'backspace', base: '', text: '' });
  });
  await act(async () => root.render(<Screen uid="b" />));
  expect(seen).toEqual(['b, screen knows b']);
  await act(async () => root.unmount());
});

test('Return on a blank row submits an empty title', async () => {
  const { events, onSubmitTitle, root } = await setup('a', { a: '' });
  await events([0, 'return']);
  expect(onSubmitTitle.mock.calls).toEqual([['a', '']]);
  await act(async () => root.unmount());
});

test('Backspace on a blank row reports it once and moves the field to the row above', async () => {
  const { events, field, onBackspaceEmpty, titles, root } = await setup('b', { a: 'Alpha', b: '' });
  expect(field().above).toBe('Alpha');
  await events([0, 'backspace'], [0, 'backspace']);
  expect(onBackspaceEmpty.mock.calls).toEqual([['b']]);
  expect(titles).toEqual({ a: 'Alpha' });
  expect(field()).toMatchObject({ line: 1, title: 'Alpha' });
  await act(async () => root.unmount());
});

test('letters typed right after that Backspace continue the title above, also if the field knew another one', async () => {
  const first = await setup('b', { a: 'Alpha', b: '' });
  await first.events([0, 'backspace'], [1, 'text', 'Alphax', 'Alpha']);
  expect(first.drafts.get('a')).toBe('Alphax');
  await act(async () => first.root.unmount());

  const { events, holds, fields, titles, drafts, root } = await setup('b', { a: 'Alpha', b: '' });
  await events([0, 'backspace'], [1, 'text', 'x', '']);
  expect(drafts.get('a')).toBe('Alphax');
  holds({ line: 1, base: '', text: 'xy' });
  expect(fields.get('a')!.current!()).toBe('Alphaxy');
  await events([1, 'return', 'xyz', '']);
  expect(titles).toEqual({ a: 'Alphaxyz', n1: '' });
  await act(async () => root.unmount());
});

test('deleting the last letter keeps the row; the next Backspace deletes it', async () => {
  const { events, drafts, onBackspaceEmpty, root } = await setup('a', { a: 'M' });
  await events([0, 'text', '', 'M']);
  expect(onBackspaceEmpty).not.toHaveBeenCalled();
  expect(drafts.get('a')).toBe('');
  await events([0, 'backspace', '', 'M']);
  expect(onBackspaceEmpty).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});

test('the last letters typed before a tap on another row are saved in the old one', async () => {
  const { events, holds, edit, field, fields, titles, onBlurTitle, onFocusTitle, root } = await setup('a', { a: 'Alpha', b: 'Beta' });
  await events([0, 'focus', 'Alpha', 'Alpha'], [0, 'text', 'Alphab', 'Alpha']);
  const handle = fields.get('a')!;
  holds({ line: 0, base: 'Alpha', text: 'Alphabe' });
  expect(handle.current!()).toBe('Alphabe');
  await edit('b');
  expect(field()).toMatchObject({ line: 1, title: 'Beta' });
  expect(onFocusTitle).toHaveBeenLastCalledWith('b', fields.get('b'));
  holds({ line: 1, base: 'Beta', text: 'Beta' });
  // The old field still answers for its own row, never with the text of the new one.
  expect(handle.current!()).toBe('Alphabe');
  await events([0, 'text', 'Alphabet', 'Alpha'], [0, 'moved', 'Alphabet', 'Alpha']);
  expect(onBlurTitle.mock.calls).toEqual([['a', 'Alphabet', handle]]);
  expect(titles).toEqual({ a: 'Alphabet', b: 'Beta' });
  await act(async () => root.unmount());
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
  expect(log).toEqual(['focus a', 'submit a Milk', 'focus n1', 'blur n1 e']);
  await act(async () => root.unmount());
});

test('a row that keeps the editor after Return gets the field back, with everything typed since', async () => {
  jest.useFakeTimers();
  const blocked = jest.fn(() => true);
  const { events, field, onSubmitTitle, drafts, root } = await setup('a', { a: '' }, { blocked });
  await events([0, 'text', 'Milk'], [0, 'return', 'Milk'], [1, 'text', 's']);
  expect(onSubmitTitle).not.toHaveBeenCalled();
  expect(field().line).toBe(0);
  blocked.mockReturnValue(false);
  await act(async () => { jest.advanceTimersByTime(RETIRE_FALLBACK_MS); });
  expect(field()).toMatchObject({ line: 1, title: 'Milk' });
  expect(drafts.get('a')).toBe('Milks');
  await act(async () => root.unmount());
  jest.useRealTimers();
});

test('accepting a date suggestion takes the phrase out of the title', async () => {
  const onDue = jest.fn((_uid: string, _title: string, _due: string) => true);
  const { events, holds, field, chip, drafts, root } = await setup('a', { a: '' }, { onDue });
  expect(chip()).toBeUndefined();
  await events([0, 'text', 'Call Ben tomorrow']);
  holds({ line: 0, base: '', text: 'Call Ben tomorrow' });
  expect(testIDOf(chip())).toBe('suggest-due-a');
  await act(async () => chip().onClick());
  expect(onDue).toHaveBeenCalledWith('a', 'Call Ben', expect.any(String));
  expect(field().handle.setTitle.mock.calls).toEqual([[0, 'Call Ben']]);
  expect(drafts.get('a')).toBe('Call Ben');
  expect(chip()).toBeUndefined();
  // A suggestion for one row says nothing about the next.
  await events([0, 'text', 'Call Ben today'], [0, 'return', 'Call Ben today']);
  expect(chip()).toBeUndefined();
  await act(async () => root.unmount());
});
