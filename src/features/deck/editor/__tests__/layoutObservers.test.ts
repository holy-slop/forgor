import { observeContentHeight } from '../layoutObservers';

class FakeResizeObserver {
  static last: FakeResizeObserver;
  observed: unknown[] = [];
  disconnected = false;
  constructor(readonly callback: () => void) {
    FakeResizeObserver.last = this;
  }
  observe(target: unknown) {
    this.observed.push(target);
  }
  disconnect() {
    this.disconnected = true;
  }
}

describe('observeContentHeight', () => {
  const original = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
  beforeEach(() => {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = FakeResizeObserver;
  });
  afterEach(() => {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = original;
  });

  function setup() {
    let height = 20.2;
    const root = { getBoundingClientRect: () => ({ height }) } as unknown as HTMLElement;
    const report = jest.fn();
    const stop = observeContentHeight(root, report);
    return { root, report, stop, setHeight: (h: number) => (height = h) };
  }

  it('observes the root and reports the rounded-up height once on mount', () => {
    const { root, report } = setup();
    expect(FakeResizeObserver.last.observed).toEqual([root]);
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith(21);
  });

  it('does not report an unchanged height again', () => {
    const { report } = setup();
    FakeResizeObserver.last.callback();
    expect(report).toHaveBeenCalledTimes(1);
  });

  it('reports a changed height', () => {
    const { report, setHeight } = setup();
    setHeight(40);
    FakeResizeObserver.last.callback();
    expect(report).toHaveBeenCalledTimes(2);
    expect(report).toHaveBeenLastCalledWith(40);
  });

  it('disconnects through the returned function', () => {
    const { stop } = setup();
    stop();
    expect(FakeResizeObserver.last.disconnected).toBe(true);
  });
});
