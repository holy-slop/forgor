import { act } from 'react';
import { createRoot } from 'test-renderer';

import type { EntryFieldProps, EntryFieldRef } from '../../../../../modules/native-drag';
import type { AccountSource } from '../../../sources';
import { listFixture } from '../../../__tests__/helpers/workspaceSource';
import { SubtaskList } from '../SubtaskList';
import { TaskDetailsSheet } from '../TaskDetailsSheet';

/** Add Subtask: several subtasks in a row, and text that wasn't submitted. */

jest.mock('../../../../../modules/native-drag');
jest.mock('@expo/ui/swift-ui', () => {
  const wrapper = ({ children }: any) => children;
  const Dialog = 'Dialog' as any;
  return new Proxy({
    ConfirmationDialog: Object.assign((props: any) => <Dialog {...props} />, { Trigger: wrapper, Actions: wrapper, Message: wrapper }),
  }, { get: (obj, key: string) => Reflect.get(obj, key) ?? key });
});
jest.mock('@expo/ui/swift-ui/modifiers', () => new Proxy({}, {
  get: (_, name: string) => name === 'shapes' ? { rectangle: () => 'rectangle', circle: () => 'circle' }
    : (...args: unknown[]) => ({ name, args }),
}));
jest.mock('../../../../ui/components/NoticeAlert', () => ({ NoticeAlert: 'Notice' }));
jest.mock('../../../../ui/details/TagCombobox', () => ({ TagCombobox: 'Tags' }));
jest.mock('../DueDatePicker', () => ({ DueDatePicker: 'Due' }));
jest.mock('../FieldText', () => ({ FieldText: 'Field' }));
jest.mock('../ListPicker', () => ({ ListPicker: 'Lists' }));

type View = ReturnType<typeof createRoot>;
const all = (view: View, match: (props: Record<string, any>, type: unknown) => boolean) =>
  view.container.queryAll((i) => match(i.props, i.type)).map((i) => i.props as Record<string, any>);
const byId = (view: View, id: string) => all(view, (props) => props.testID === id)[0];
const entry = (view: View) => byId(view, 'subtask-input') as EntryFieldProps & { handle: jest.Mocked<EntryFieldRef> };

function renderList(props: Partial<Parameters<typeof SubtaskList>[0]> = {}) {
  const calls = { onAdd: jest.fn(), onType: jest.fn() };
  const view = createRoot();
  const render = (change: typeof props = {}) => {
    props = { ...props, ...change };
    act(() => view.render(
      <SubtaskList subtasks={[]} pending={[]} typed="" onOpen={jest.fn()} accent="#007AFF" {...calls} {...props} />,
    ));
  };
  render();
  return { view, render, ...calls };
}

describe('SubtaskList', () => {
  test('counts the subtasks that are not created yet and adds what Return submits', () => {
    const { view, onAdd } = renderList({ pending: ['a', 'b'] });
    expect(entry(view)).toMatchObject({ entries: 2, label: 'Add subtask', placeholder: 'Add Subtask' });
    act(() => entry(view).onSubmit('milk'));
    expect(onAdd.mock.calls).toEqual([['milk']]);
  });

  test('starts with the typed text and reports edits', () => {
    const { view, onType } = renderList({ typed: 'mi' });
    expect(entry(view).initialText).toBe('mi');
    act(() => entry(view).onChangeText!('mil'));
    expect(onType).toHaveBeenLastCalledWith('mil');
  });

  test.each(['typed here', 'there from the start'])('clears the field once when its text (%s) was consumed', (how) => {
    const { view, render } = renderList({ typed: how === 'typed here' ? '' : 'milk' });
    if (how === 'typed here') act(() => entry(view).onChangeText!('milk'));
    render({ typed: 'milk' });
    render({ typed: '' });
    render({ pending: [] });
    expect(entry(view).handle.clear).toHaveBeenCalledTimes(1);
  });

  test('neither Return nor deleting the text by hand clears the field', () => {
    const { view, render } = renderList();
    act(() => entry(view).onChangeText!('milk'));
    render({ typed: 'milk' });
    act(() => entry(view).onSubmit('milk'));
    render({ typed: '', pending: ['milk'] });
    act(() => entry(view).onChangeText!('b'));
    render({ typed: 'b' });
    act(() => entry(view).onChangeText!(''));
    render({ typed: '' });
    expect(entry(view).handle.clear).not.toHaveBeenCalled();
  });
});

describe('the sheet', () => {
  async function sheet(change: (account: AccountSource) => AccountSource = (account) => account) {
    const fx = await listFixture(
      [{ uid: 'p', title: 'Parent' }, { uid: 'c', title: 'Child', parentUid: 'p' }],
      { name: 'A', others: [{ name: 'B' }] },
    );
    const env = { account: change(fx.account), meta: fx.meta };
    const view = createRoot();
    await act(async () => view.render(
      <TaskDetailsSheet env={env} target={{ listId: fx.listId, uid: 'p' }} onClose={jest.fn()} />,
    ));
    const pending = () => all(view, (_, type) => type === 'Text').map((props) => props.children);
    const press = (id: string) => act(async () => byId(view, id).onPress());
    const added = () => fx.account.tasks().filter((t) => !['p', 'c'].includes(t.task.uid)).map((t) => t.task.title);
    const isPresented = () => all(view, (_, type) => type === 'BottomSheet')[0].isPresented;
    const close = async () => {
      await act(async () => view.unmount());
      fx.workspace.dispose();
    };
    return { ...fx, view, pending, press, added, isPresented, close };
  }

  test('test, a, b typed without a render between become three subtasks', async () => {
    const { view, pending, press, added, isPresented, close } = await sheet();
    // One set of handlers for all three, as when Return is quicker than the first row.
    const { onChangeText, onSubmit, handle } = entry(view) as Required<ReturnType<typeof entry>>;
    await act(async () => {
      for (const title of ['test', 'a', 'b']) {
        onChangeText(title);
        onSubmit(title);
      }
    });
    expect(pending()).toEqual(expect.arrayContaining(['test', 'a', 'b']));
    expect(entry(view).entries).toBe(3);
    expect(handle.clear).not.toHaveBeenCalled();
    await press('details-done');
    expect(isPresented()).toBe(false);
    expect(added()).toEqual(['test', 'a', 'b']);
    await close();
  });

  test('text left in the field makes Cancel ask and is added by Done', async () => {
    const { view, press, added, isPresented, close } = await sheet();
    await act(async () => entry(view).onChangeText!('milk'));
    await press('details-cancel');
    expect(isPresented()).toBe(true);
    expect(all(view, (_, type) => type === 'Dialog')[0].isPresented).toBe(true);
    await press('details-done');
    expect(isPresented()).toBe(false);
    expect(added()).toEqual(['milk']);
    await close();
  });

  test("the text is back after a subtask's details", async () => {
    const { view, press, close } = await sheet();
    await act(async () => entry(view).onChangeText!('milk'));
    await press('subtask-c');
    expect(entry(view).initialText).toBe('');
    await press('details-cancel');
    expect(entry(view).initialText).toBe('milk');
    expect(entry(view).handle.clear).not.toHaveBeenCalled();
    await close();
  });

  test('a failed move leaves the added text neither in the field nor to be added again', async () => {
    let failures = 1;
    const { view, press, added, isPresented, ids, close } = await sheet((account) => ({
      ...account,
      moveTask: async (...args) => {
        if (failures-- > 0) throw new Error('Could not move.');
        return account.moveTask(...args);
      },
    }));
    await act(async () => all(view, (_, type) => type === 'Lists')[0].onChange(ids.B));
    await act(async () => entry(view).onChangeText!('milk'));
    await press('details-done');
    expect(isPresented()).toBe(true);
    expect(entry(view).handle.clear).toHaveBeenCalledTimes(1);
    expect(added()).toEqual(['milk']);
    await press('details-done');
    expect(isPresented()).toBe(false);
    expect(added()).toEqual(['milk']);
    await close();
  });
});
