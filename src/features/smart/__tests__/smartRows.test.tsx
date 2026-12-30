/** What each smart list shows on iOS; `SmartScreen.android.test.tsx` expects the same of Android. */
import { act } from 'react';
import { createRoot } from 'test-renderer';

import { withWorkspace } from '../../__tests__/helpers/withWorkspace';
import { workspaceHome } from '../../__tests__/helpers/workspaceSource';
import { SmartScreen } from '../SmartScreen';
import { NOW, rowId, SHOWN, smartWorkspace } from './helpers/smartFixture';

jest.mock('@expo/ui/swift-ui', () => {
  const wrapper = ({ children }: React.PropsWithChildren) => children;
  return new Proxy(
    { Alert: () => null, SwipeActions: Object.assign(wrapper, { Actions: () => null }), Toolbar: Object.assign(wrapper, { Content: () => null }) },
    { get: (obj, key: string) => Reflect.get(obj, key) ?? key },
  );
});
jest.mock('@expo/ui/swift-ui/modifiers', () => new Proxy(
  { shapes: { rectangle: () => {} }, Animation: { easeInOut: () => {}, snappy: () => {} } },
  { get: (obj, key: string) => Reflect.get(obj, key) ?? ((value: unknown) => value) },
));
jest.mock('../../tasks/details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'Sheet' }));

beforeEach(() => jest.useFakeTimers({ now: NOW, doNotFake: ['queueMicrotask', 'setImmediate', 'nextTick'] }));
afterEach(() => jest.useRealTimers());

test.each(Object.entries(SHOWN))('%s', async (route, shown) => {
  const { workspace, nameOf } = await smartWorkspace();
  const root = createRoot();
  await act(async () => root.render(withWorkspace(workspace, (
    <SmartScreen services={workspaceHome(workspace)} route={route} active close={jest.fn()} card={jest.fn()}
      deck={{ session: id => workspace.boardSession(id), open: jest.fn() }} />
  ))));
  const isHeading = (modifiers: unknown) => Array.isArray(modifiers) && modifiers.some(m => m?.textStyle === 'title3');
  expect(root.container.queryAll(i => rowId(i.props.testID) !== undefined || isHeading(i.props.modifiers))
    .map(i => i.props.testID ? nameOf(rowId(i.props.testID)!) : '# ' + i.props.children)).toEqual(shown);
  await act(async () => root.unmount());
  workspace.dispose();
});
