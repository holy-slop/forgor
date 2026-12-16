import { act, useState } from 'react';
import { createRoot } from 'test-renderer';
import { NEXT_NOTICE_DELAY_MS, NoticeAlert } from '../NoticeAlert';

jest.mock('@expo/ui/swift-ui', () => ({
  Alert: Object.assign((props: any) => jest.requireActual('react').createElement('Alert', props, props.children), {
    Trigger: 'Trigger',
    Message: 'Message',
    Actions: 'Actions',
  }),
  Button: 'Button',
  Text: 'Text',
}));

function Queue({ initial }: { initial: string[] }) {
  const [queue, setQueue] = useState(initial);
  return <NoticeAlert title="Note" message={queue[0]} onDismiss={() => setQueue((q) => q.slice(1))} />;
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test('one tap dismisses one message; the next one is presented after the alert has closed', async () => {
  const root = createRoot();
  await act(async () => root.render(<Queue initial={['first', 'second']} />));
  const alert = () => root.container.queryAll((i) => i.type === 'Alert')[0].props;
  const ok = () => root.container.queryAll((i) => i.props.testID === 'notice-ok')[0].props;
  expect(alert().isPresented).toBe(true);

  // OK and the native dismissal both report the same tap.
  await act(async () => {
    ok().onPress();
    alert().onIsPresentedChange(false);
  });
  expect(alert().isPresented).toBe(false); // a change of isPresented makes the native alert present again

  await act(async () => jest.advanceTimersByTime(NEXT_NOTICE_DELAY_MS));
  expect(alert().isPresented).toBe(true);
  expect(root.container.queryAll((i) => i.type === 'Text').map((t) => t.props.children)).toContain('second');

  await act(async () => alert().onIsPresentedChange(false));
  await act(async () => jest.advanceTimersByTime(NEXT_NOTICE_DELAY_MS));
  expect(alert().isPresented).toBe(false);
  await act(async () => root.unmount());
});
