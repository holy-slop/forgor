import { act, createElement } from 'react';
import { createRoot } from 'test-renderer';

import { useReturnKey, ZWSP } from '../returnKey';

/**
 * On the device `@expo/ui` runs the worklet on the UI runtime (`__RUNTIME_KIND` 2). There it must
 * fix the native text synchronously and reach JS only through `scheduleOnRN`. Jest has no
 * react-native-worklets native module, so the package is mocked (`returnKey` requires it optionally at load).
 */

const mockScheduleOnRN = jest.fn();
// A wrapper: the factory runs when `returnKey` is imported, before this file's `const` is set.
jest.mock('react-native-worklets', () => ({
  scheduleOnRN: (...args: unknown[]) => mockScheduleOnRN(...args),
}));

const runtime = globalThis as { __RUNTIME_KIND?: number };
let saved: number | undefined;
beforeEach(() => {
  saved = runtime.__RUNTIME_KIND;
  mockScheduleOnRN.mockClear();
});
afterEach(() => {
  runtime.__RUNTIME_KIND = saved;
});

function Probe(props: { text: { value: string }; before?: { value: string }; onLine: (value: string, submit: boolean) => void }) {
  return createElement('Probe', { fn: useReturnKey(props.text as never, 'title', props.onLine, undefined, props.before) });
}

async function setup(initial: string, before?: { value: string }) {
  const text = { value: initial };
  const onLine = jest.fn();
  const root = createRoot();
  await act(async () => root.render(<Probe text={text} before={before} onLine={onLine} />));
  const fn: (value: string) => void = root.container.queryAll((i) => i.type === 'Probe')[0]!.props.fn;
  return { text, onLine, fn, root };
}

test('on the UI runtime, Return fixes the native text at once and reaches JS via scheduleOnRN', async () => {
  const { text, onLine, fn, root } = await setup('Alpha');
  runtime.__RUNTIME_KIND = 2;
  text.value = 'Alpha\n';
  fn('Alpha\n');
  expect(text.value).toBe('Alpha');
  expect(onLine).not.toHaveBeenCalled(); // not synchronously on the UI thread
  expect(mockScheduleOnRN).toHaveBeenCalledTimes(1);
  const [deliver, ...args] = mockScheduleOnRN.mock.calls[0];
  expect(args).toEqual(['Alpha\n', true]);
  deliver(...args); // what the JS thread runs later
  expect(onLine).toHaveBeenCalledWith('Alpha\n', true);
  runtime.__RUNTIME_KIND = saved;
  await act(async () => root.unmount());
});

test('on the UI runtime, Backspace to empty puts the placeholder back before scheduling JS', async () => {
  const { text, onLine, fn, root } = await setup(ZWSP);
  runtime.__RUNTIME_KIND = 2;
  text.value = '';
  fn('');
  expect(text.value).toBe(ZWSP);
  expect(onLine).not.toHaveBeenCalled();
  expect(mockScheduleOnRN.mock.calls[0].slice(1)).toEqual(['', false]);
  runtime.__RUNTIME_KIND = saved;
  await act(async () => root.unmount());
});

test('on the React Native runtime the handler is called directly', async () => {
  const { onLine, fn, root } = await setup('Alpha');
  runtime.__RUNTIME_KIND = 1;
  fn('Alph');
  expect(onLine).toHaveBeenCalledWith('Alph', false);
  expect(mockScheduleOnRN).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});

test('on the UI runtime, pasted lines are taken apart there and reach JS via scheduleOnRN', async () => {
  const before = { value: 'Alpha' };
  const { text, onLine, fn, root } = await setup('Alpha', before);
  runtime.__RUNTIME_KIND = 2;
  text.value = 'Alpha\nBeta\nGamma';
  fn(text.value);
  expect(text.value).toBe('Alpha');
  expect(before.value).toBe('Alpha');
  expect(onLine).not.toHaveBeenCalled();
  expect(mockScheduleOnRN.mock.calls[0].slice(1)).toEqual(['Alpha\nBeta\nGamma', true, ['Alpha', 'Beta', 'Gamma']]);
  runtime.__RUNTIME_KIND = saved;
  await act(async () => root.unmount());
});
