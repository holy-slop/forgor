import * as browser from 'expo-web-browser';
import { pollLoginFlow } from '../../../data/loginFlow';
import { browserLogin } from '../LoginScreen';

jest.mock('@expo/ui/swift-ui', () => ({}));
jest.mock('@expo/ui/swift-ui/modifiers', () => ({}));
jest.mock('expo-web-browser', () => ({
  openBrowserAsync: jest.fn(() => new Promise(() => {})),
  dismissBrowser: jest.fn(async () => ({})),
}));
jest.mock('../../../data/loginFlow', () => ({
  startLoginFlow: async () => ({ loginUrl: 'https://example.test' }),
  pollLoginFlow: jest.fn(),
}));

it('aborts polling and awaits browser dismissal before returning a poll failure', async () => {
  jest.mocked(pollLoginFlow).mockRejectedValueOnce(new Error('timeout'));
  let close!: () => void;
  jest.mocked(browser.dismissBrowser).mockImplementationOnce(() => new Promise(resolve => {
    close = () => resolve({ type: 'dismiss' } as Awaited<ReturnType<typeof browser.dismissBrowser>>);
  }));
  const retry = jest.fn();
  const attempt = browserLogin('example.test').catch(retry);
  await new Promise(resolve => setImmediate(resolve));
  expect(browser.dismissBrowser).toHaveBeenCalledTimes(1);
  expect(jest.mocked(pollLoginFlow).mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(retry).not.toHaveBeenCalled();
  close();
  await attempt;
  expect(retry).toHaveBeenCalledTimes(1);
});

it('closes Safari on unmount even with an unresolved poll', async () => {
  jest.clearAllMocks();
  jest.mocked(pollLoginFlow).mockImplementationOnce(() => new Promise(() => {}));
  const owner = new AbortController();
  const attempt = expect(browserLogin('example.test', owner.signal)).rejects.toThrow('cancelled');
  await new Promise(resolve => setImmediate(resolve));
  owner.abort();
  await new Promise(resolve => setImmediate(resolve));
  expect(browser.dismissBrowser).toHaveBeenCalledTimes(1);
  expect(jest.mocked(pollLoginFlow).mock.calls[0][1]?.signal?.aborted).toBe(true);
  await attempt;
});

it('times out a stalled poll and dismisses before retry', async () => {
  jest.useFakeTimers();
  try {
    jest.clearAllMocks();
    jest.mocked(pollLoginFlow).mockImplementationOnce(() => new Promise(() => {}));
    const failed = expect(browserLogin('example.test')).rejects.toThrow('timed out');
    await jest.advanceTimersByTimeAsync(20 * 60 * 1000);
    expect(browser.dismissBrowser).toHaveBeenCalledTimes(1);
    expect(jest.mocked(pollLoginFlow).mock.calls[0][1]?.signal?.aborted).toBe(true);
    await failed;
  } finally {
    jest.useRealTimers();
  }
});
