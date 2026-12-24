import { act } from 'react';
import { createRoot } from 'test-renderer';
import { editingActivity } from '../../../ui/editingActivity';
import { EditableTitle } from '../EditableTitle';

/**
 * The caret must be at the end before the field takes focus. `@expo/ui`'s TextField only applies a
 * selection that changes after the field first rendered (`onChange`, TextFieldView.swift:317), and
 * `autoFocus` focuses in that first render (TextFieldView.swift:275). So the editor focuses the
 * field itself once it appeared, and sends the selection first: both native calls run on the main
 * queue in call order.
 */

const mockCalls: string[] = [];

jest.mock('@expo/ui/swift-ui', () => {
  const React = jest.requireActual('react');
  return {
    Button: 'Button',
    useNativeState: (initial: string) => React.useState(() => ({ value: initial }))[0],
    TextField: function TextField({ ref, ...props }: any) {
      const [handle] = React.useState(() => ({
        blur: async () => void mockCalls.push('blur'),
        focus: async () => void mockCalls.push('focus'),
        setSelection: async (start: number, end: number) => void mockCalls.push(`select ${start}-${end}`),
      }));
      React.useImperativeHandle(ref, () => handle, [handle]);
      return React.createElement('TextField', props);
    },
  };
});

beforeEach(() => {
  mockCalls.length = 0;
});

async function setup(initialTitle: string, blocked = false) {
  const onFocusTitle = jest.fn();
  const root = createRoot();
  await act(async () => {
    root.render(
      <EditableTitle
        uid="a"
        initialTitle={initialTitle}
        drafts={new Map()}
        blocked={() => blocked}
        registerField={() => {}}
        onSubmitTitle={() => {}}
        onBlurTitle={() => {}}
        onFocusTitle={onFocusTitle}
        onBackspaceEmpty={() => {}}
      />,
    );
  });
  const field = (): any => root.container.queryAll((i) => i.type === 'TextField')[0]!.props;
  const appear = () => act(async () => field().modifiers.find((m: any) => m.$type === 'onAppear').eventListener({}));
  return { root, field, appear, onFocusTitle };
}

test('the title field does not focus itself on mount', async () => {
  const { root, field } = await setup('Alpha');
  expect(field().autoFocus).toBeFalsy();
  await act(async () => root.unmount());
});

test('once the field appeared, the caret goes to the end before the field takes focus', async () => {
  const { root, appear } = await setup('Alpha');
  await appear();
  expect(mockCalls).toEqual(['select 5-5', 'focus']);
  await act(async () => root.unmount());
});

test('a new blank row puts the caret after its placeholder character before taking focus', async () => {
  const { root, appear } = await setup('');
  await appear();
  expect(mockCalls).toEqual(['select 1-1', 'focus']);
  await act(async () => root.unmount());
});

test('a blocked editor does not take focus when its field appears', async () => {
  const { root, appear } = await setup('Alpha', true);
  await appear();
  expect(mockCalls).toEqual([]);
  await act(async () => root.unmount());
});

test('the focus report still puts the caret at the end (UIKit may move it while focusing)', async () => {
  const { root, field, onFocusTitle } = await setup('Alpha');
  await act(async () => field().onFocusChange(true));
  expect(mockCalls).toEqual(['select 5-5']);
  expect(onFocusTitle).toHaveBeenCalledWith('a', expect.anything());
  await act(async () => root.unmount());
});

test('a focused title counts as editing (the conflict editor waits for it), until it blurs or unmounts (F1)', async () => {
  const { root, field } = await setup('Alpha');
  expect(editingActivity.getSnapshot()).toBe(0);
  await act(async () => field().onFocusChange(true));
  expect(editingActivity.getSnapshot()).toBe(1);
  await act(async () => field().onFocusChange(false));
  expect(editingActivity.getSnapshot()).toBe(0);
  await act(async () => field().onFocusChange(true));
  await act(async () => root.unmount());
  expect(editingActivity.getSnapshot()).toBe(0);
});
