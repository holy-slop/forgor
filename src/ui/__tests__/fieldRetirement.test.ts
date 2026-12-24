import { createRetirement } from '../fieldRetirement';

describe('createRetirement', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('is released when the next field reports focus', () => {
    const expire = jest.fn();
    const r = createRetirement({ fallbackMs: 800 });
    r.retire('a', expire);
    expect(r.pending()).toEqual(['a']);
    r.focused('b');
    expect(r.pending()).toEqual([]);
    jest.advanceTimersByTime(1000);
    expect(expire).not.toHaveBeenCalled();
  });

  it('expires after the fallback without focus', () => {
    const expire = jest.fn();
    const r = createRetirement({ fallbackMs: 800 });
    r.retire('a', expire);
    jest.advanceTimersByTime(799);
    expect(expire).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(expire).toHaveBeenCalledWith('a');
    expect(r.pending()).toEqual([]);
  });

  it('restarts the deadline when retired again', () => {
    const expire = jest.fn();
    const r = createRetirement({ fallbackMs: 800 });
    r.retire('a', expire);
    jest.advanceTimersByTime(500);
    r.retire('a', expire);
    jest.advanceTimersByTime(500);
    expect(expire).not.toHaveBeenCalled();
    jest.advanceTimersByTime(300);
    expect(expire).toHaveBeenCalledTimes(1);
  });

  it('cancel drops one id, dispose all', () => {
    const expire = jest.fn();
    const r = createRetirement({ fallbackMs: 800 });
    r.retire('a', expire);
    r.retire('b', expire);
    r.cancel('a');
    expect(r.pending()).toEqual(['b']);
    r.dispose();
    jest.advanceTimersByTime(1000);
    expect(expire).not.toHaveBeenCalled();
    expect(r.pending()).toEqual([]);
  });
});
