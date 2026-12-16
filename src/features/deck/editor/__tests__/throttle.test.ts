import { createThrottle } from '../throttle';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it('runs once per interval, after the last schedule in it', () => {
  const run = jest.fn();
  const throttle = createThrottle(run, 150);
  throttle.schedule();
  jest.advanceTimersByTime(100);
  throttle.schedule();
  expect(run).not.toHaveBeenCalled();
  jest.advanceTimersByTime(50);
  expect(run).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(500);
  expect(run).toHaveBeenCalledTimes(1);
});

it('flushes a pending run at once, and only a pending one', () => {
  const run = jest.fn();
  const throttle = createThrottle(run, 150);
  expect(throttle.flush()).toBe(false);
  throttle.schedule();
  expect(throttle.flush()).toBe(true);
  expect(run).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(500);
  expect(run).toHaveBeenCalledTimes(1);
});

it('cancels a pending run', () => {
  const run = jest.fn();
  const throttle = createThrottle(run, 150);
  throttle.schedule();
  throttle.cancel();
  jest.advanceTimersByTime(500);
  expect(run).not.toHaveBeenCalled();
});
