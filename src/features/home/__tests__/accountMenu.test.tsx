import { act } from 'react';
import { createRoot } from 'test-renderer';
import type { AccountConnection } from '../../../data/account/connection';
import { makeWorkspace } from '../../../data/store/__tests__/fixtures';
import type { Workspace } from '../../../data/workspace';
import { withWorkspace } from '../../__tests__/helpers/withWorkspace';
import { HomeScreen } from '../HomeScreen';

/** Home's ••• menu: Nextcloud… opens the account sheet; Sign In Again… shows while the sign-in expired. */

jest.mock('@expo/ui/swift-ui', () => {
  const wrapper = ({ children }: any) => children;
  return new Proxy({
    useNativeState: String,
    BottomSheet: (props: any) => jest.requireActual('react').createElement('Sheet', props, props.anchor, props.children),
    Toolbar: Object.assign(wrapper, { Content: 'Content' }),
    Alert: Object.assign(wrapper, { Trigger: 'Trigger', Message: 'Message', Actions: 'Actions' }),
    SwipeActions: Object.assign(wrapper, { Actions: 'Actions' }),
    List: Object.assign(wrapper, { ForEach: () => null }),
  }, { get: (obj, key: string) => Reflect.get(obj, key) ?? key });
});
jest.mock('../../../ui/components/States', () => ({
  ErrorBanner: 'Banner', EmptyState: 'Empty', LoadingState: 'Loading', StatusLine: 'Status',
}));
jest.mock('../../../ui/components/NoticeAlert', () => ({ NoticeAlert: 'NoticeAlert', NEXT_NOTICE_DELAY_MS: 400 }));
jest.mock('../useHome', () => ({
  useHome: () => ({
    rows: [], home: { rows: [], counts: {}, smart: [], tags: [] }, lists: [], tasks: [], refresh: jest.fn(),
  }),
}));
jest.mock('../../smart/Results', () => ({ useResultDelete: () => ({}), SearchResults: 'SearchResults' }));
jest.mock('../../smart/SmartEditor', () => ({}));
jest.mock('../../tasks/details/TaskDetailsSheet', () => ({ TaskDetailsSheet: 'Sheet' }));
jest.mock('../../account/AccountSheet', () => ({
  ...jest.requireActual('../../account/AccountSheet'),
  AccountSheet: 'AccountSheet',
}));

let workspace: Workspace;
beforeEach(async () => { ({ workspace } = await makeWorkspace()); });

function fakeConnection(): AccountConnection {
  return { renew: jest.fn(async () => undefined) } as unknown as AccountConnection;
}

async function render(nextcloud?: { connection: AccountConnection; expired: boolean }) {
  const root = createRoot();
  await act(async () => root.render(withWorkspace(workspace,
    <HomeScreen services={{} as any} navigate={jest.fn()} active nextcloud={nextcloud} />)));
  return root;
}
const find = (root: Awaited<ReturnType<typeof render>>, testID: string) =>
  root.container.queryAll((i) => i.props.testID === testID);

test('Nextcloud… opens the account sheet', async () => {
  const none = await render();
  expect(find(none, 'home-account')).toEqual([]);
  await act(async () => none.unmount());

  const connection = fakeConnection();
  const root = await render({ connection, expired: false });
  expect(find(root, 'home-account')[0].props.label).toBe('Nextcloud…');
  expect(find(root, 'home-sign-in-again')).toEqual([]);
  expect(root.container.queryAll((i) => i.type === 'AccountSheet')).toEqual([]);
  await act(async () => find(root, 'home-account')[0].props.onPress());
  const sheet = root.container.queryAll((i) => i.type === 'AccountSheet')[0];
  expect(sheet.props.connection).toBe(connection);
  expect(root.container.queryAll((i) => i.type === 'Sheet')[0].props.isPresented).toBe(true);
  await act(async () => sheet.props.onClose());
  expect(root.container.queryAll((i) => i.type === 'AccountSheet')).toEqual([]);
  await act(async () => root.unmount());
});

test('Sign In Again… shows while the sign-in expired and runs renew; a refusal says why', async () => {
  const connection = fakeConnection();
  const root = await render({ connection, expired: true });
  const item = find(root, 'home-sign-in-again')[0];
  expect(item.props.label).toBe('Sign In Again…');
  await act(async () => item.props.onPress());
  expect(connection.renew).toHaveBeenCalledTimes(1);
  const notice = () => root.container.queryAll((i) => i.type === 'NoticeAlert' && i.props.title === 'Nextcloud')[0]?.props.message;
  expect(notice()).toBeUndefined();

  jest.mocked(connection.renew).mockRejectedValueOnce(new Error('Sign in as alice to keep syncing, or sign out first.'));
  await act(async () => item.props.onPress());
  expect(notice()).toBe('Sign in as alice to keep syncing, or sign out first.');
  // A cancelled sign-in says nothing.
  await act(async () => root.container.queryAll((i) => i.type === 'NoticeAlert' && i.props.title === 'Nextcloud')[0].props.onDismiss());
  jest.mocked(connection.renew).mockRejectedValueOnce(new Error('Login cancelled'));
  await act(async () => item.props.onPress());
  expect(notice()).toBeUndefined();
  await act(async () => root.unmount());
});
