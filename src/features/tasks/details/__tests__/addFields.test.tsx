import { act } from 'react';
import { createRoot } from 'test-renderer';

import { listFixture } from '../../../__tests__/helpers/workspaceSource';
import { TaskDetailsSheet } from '../TaskDetailsSheet';

/** Add Tag and Add Subtask in the iOS details sheet, with the real fields. Android: `TaskDetailsSheet.android.test.tsx`. */

jest.mock('@expo/ui/swift-ui', () => {
  const React = jest.requireActual('react');
  const wrapper = ({ children }: any) => children ?? null;
  return new Proxy({
    TextField: function TextField({ ref, ...props }: any) {
      const [handle] = React.useState(() => ({ blur: async () => {}, focus: async () => {}, clear: async () => { props.text.value = ''; } }));
      React.useImperativeHandle(ref, () => handle, [handle]);
      return React.createElement('TextField', props);
    },
    useNativeState: (initial: string) => React.useState(() => ({ value: initial }))[0],
    ConfirmationDialog: Object.assign((props: any) => React.createElement('Dialog', props), { Trigger: wrapper, Actions: wrapper }),
  }, { get: (obj, key: string) => Reflect.get(obj, key) ?? key });
});
jest.mock('@expo/ui/swift-ui/modifiers', () => new Proxy({}, {
  get: (_, name: string) => name === 'shapes' ? { rectangle: () => {}, circle: () => {} } : (...args: unknown[]) => ({ name, args }),
}));
jest.mock('../../../../ui/components/NoticeAlert', () => ({ NoticeAlert: 'Notice' }));
jest.mock('../DueDatePicker', () => ({ DueDatePicker: 'Due' }));

async function open() {
  const fx = await listFixture([
    { uid: 'a', title: 'Alpha', tags: ['home'] }, { uid: 's', title: 'Sub', parentUid: 'a' }, { uid: 'b', title: 'Beta', tags: ['Work'] },
  ]);
  const root = createRoot();
  await act(async () => root.render(
    <TaskDetailsSheet env={{ account: fx.account, meta: fx.meta }} target={{ listId: fx.listId, uid: 'a' }} onClose={() => {}} />,
  ));
  const get = (id: string): any => root.container.queryAll(i => i.props.testID === id)[0]?.props;
  const type = (id: string, value: string) => act(async () => {
    get(id).text.value = value;
    get(id).onTextChange(value);
  });
  const press = (id: string) => act(async () => get(id).onPress());
  const tasks = () => Object.values(fx.source.getSnapshot().ui.tasks);
  const sheet = () => root.container.queryAll(i => i.type === 'BottomSheet')[0]?.props;
  return { ...fx, root, get, type, press, tasks, sheet, subtasks: () => tasks().filter(t => t.parentUid === 'a').map(t => t.title).sort() };
}

test('pasted lines are added one by one, and the field is empty again', async () => {
  const { root, get, type, press, source, subtasks } = await open();
  await type('subtask-input', 'one\n two\r\n\nthree\n');
  expect(get('subtask-input').text.value).toBe('');
  await type('tag-field', 'WORK\nshop\nHome\nShop');
  expect(get('tag-field').text.value).toBe('');
  await press('details-done');
  expect(subtasks()).toEqual(['Sub', 'one', 'three', 'two']);
  expect(source.getSnapshot().ui.tasks.a.tags).toEqual(['home', 'Work', 'shop']);
  await act(async () => root.unmount());
});
