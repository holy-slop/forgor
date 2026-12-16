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

test('an open alert keeps its event and acknowledges that event, even if another one takes the lead', async () => {
  const root = createRoot();
  const dismissed: (string | undefined)[] = [];
  const render = (message: string, eventKey: string) =>
    root.render(<NoticeAlert title="Note" message={message} eventKey={eventKey} onDismiss={(key) => dismissed.push(key)} />);
  await act(async () => render('conflict', 'c1'));
  const texts = () => root.container.queryAll((i) => i.type === 'Text').map((t) => t.props.children);
  // A local event arrives and the screen now names it first.
  await act(async () => render('settings failed', 'l1'));
  expect(texts()).toContain('conflict');
  expect(texts()).not.toContain('settings failed');
  await act(async () => root.container.queryAll((i) => i.props.testID === 'notice-ok')[0].props.onPress());
  expect(dismissed).toEqual(['c1']);
  await act(async () => jest.advanceTimersByTime(NEXT_NOTICE_DELAY_MS));
  expect(texts()).toContain('settings failed');
  await act(async () => root.unmount());
});
