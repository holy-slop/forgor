import { act, useEffect, useState } from 'react';
import { createRoot } from 'test-renderer';
import { NoticeAlert } from '../NoticeAlert';
import { useNoticeQueue, type NoticeQueue } from '../useNoticeQueue';

jest.mock('@expo/ui/swift-ui', () => {
  const { createElement } = jest.requireActual('react');
  return {
  Alert: Object.assign((props: any) => createElement('Alert', props, props.children), {
    Trigger: 'Trigger',
    Message: 'Message',
    Actions: 'Actions',
  }),
  Button: 'Button',
  Text: 'Text',
  };
});

const roots: ReturnType<typeof createRoot>[] = [];
afterEach(async () => {
  await act(async () => roots.splice(0).forEach((r) => r.unmount()));
});

let latest: NoticeQueue;
let cleared: string[];

function Screen({ lists, paused }: { lists: { key: string; id: number; message: string }[]; paused?: boolean }) {
  const [local, setLocal] = useState([{ id: 1, message: 'local one' }]);
  const queue = useNoticeQueue([
    { key: 'local', notice: local[0], acknowledge: (id) => setLocal((l) => l.filter((n) => n.id !== id)) },
    ...lists.map((l) => ({
      key: l.key,
      notice: { id: l.id, message: l.message },
      acknowledge: (id: number) => void cleared.push(l.key + id),
    })),
  ], { paused });
  useEffect(() => {
    latest = queue;
  });
  return null;
}

async function mount(lists: { key: string; id: number; message: string }[]) {
  cleared = [];
  const root = createRoot();
  roots.push(root);
  await act(async () => root.render(<Screen lists={lists} />));
  return root;
}

test('the oldest source shows first and acknowledging moves on to the next', async () => {
  await mount([{ key: 'list-a', id: 7, message: 'from list' }]);
  expect(latest.message).toBe('local one');
  await act(async () => latest.onDismiss(latest.eventKey));
  expect(latest.message).toBe('from list');
  await act(async () => latest.onDismiss(latest.eventKey));
  expect(cleared).toEqual(['list-a7']);
});

test('acknowledging by a stale id or an unknown source clears nothing', async () => {
  await mount([{ key: 'list-a', id: 7, message: 'from list' }]);
  const stale = 'list-a:6';
  const replaced = 'list-gone:7';
  await act(async () => {
    latest.onDismiss(stale);
    latest.onDismiss(replaced);
    latest.onDismiss('local:99');
    latest.onDismiss('none');
  });
  expect(cleared).toEqual([]);
  expect(latest.message).toBe('local one');
});

test('nothing queued has the "none" key and paused hides notices', async () => {
  const root = await mount([]);
  await act(async () => latest.onDismiss(latest.eventKey));
  expect(latest).toMatchObject({ message: undefined, eventKey: 'none' });
  await act(async () => root.render(<Screen lists={[{ key: 'list-a', id: 7, message: 'x' }]} paused />));
  expect(latest).toMatchObject({ message: undefined, eventKey: 'none' });
  await act(async () => root.render(<Screen lists={[{ key: 'list-a', id: 7, message: 'x' }]} />));
  expect(latest.message).toBe('x');
});

test('a notice cleared at its source while its alert is open keeps the alert until OK, which acknowledges nothing', async () => {
  const acknowledged: number[] = [];
  function Shown({ held }: { held: boolean }) {
    const notice = held ? { id: 3, message: 'gone soon' } : undefined;
    const queue = useNoticeQueue([{ key: 'list', notice, acknowledge: (id) => void acknowledged.push(id) }]);
    return <NoticeAlert title="Note" {...queue} />;
  }
  const root = createRoot();
  roots.push(root);
  await act(async () => root.render(<Shown held />));
  const alert = () => root.container.queryAll((i) => i.type === 'Alert')[0].props;
  const text = () => root.container.queryAll((i) => i.type === 'Text').map((t) => t.props.children);
  expect(alert().isPresented).toBe(true);

  await act(async () => root.render(<Shown held={false} />));
  expect(alert().isPresented).toBe(true);
  expect(text()).toContain('gone soon');

  await act(async () => root.container.queryAll((i) => i.props.testID === 'notice-ok')[0].props.onPress());
  expect(alert().isPresented).toBe(false);
  expect(acknowledged).toEqual([]);
});
