import { networkConnectivity, toOnline } from '../connectivity';

jest.mock('expo-network', () => ({
  getNetworkStateAsync: jest.fn(),
  addNetworkStateListener: jest.fn(),
}));

const network = jest.requireMock('expo-network') as {
  getNetworkStateAsync: jest.Mock;
  addNetworkStateListener: jest.Mock;
};

describe('toOnline', () => {
  it.each([
    [{ isConnected: false }, false],
    [{ isConnected: true, isInternetReachable: false }, false],
    [{ isConnected: false, isInternetReachable: true }, false],
    [{ isConnected: true, isInternetReachable: true }, true],
    [{ isConnected: true }, true],
    [{ isConnected: true, isInternetReachable: null }, true],
    [{}, undefined],
    [{ isInternetReachable: true }, undefined],
    [{ isInternetReachable: false }, false],
  ])('maps %j to %s', (state, expected) => {
    expect(toOnline(state)).toBe(expected);
  });
});

describe('networkConnectivity', () => {
  let emit: (state: { isConnected?: boolean; isInternetReachable?: boolean }) => void;
  const remove = jest.fn();
  beforeEach(() => {
    remove.mockReset();
    network.getNetworkStateAsync.mockReset();
    network.addNetworkStateListener.mockReset();
    network.addNetworkStateListener.mockImplementation((l) => {
      emit = l;
      return { remove };
    });
  });

  it('is undefined until the first state, then follows updates and notifies on change only', async () => {
    network.getNetworkStateAsync.mockResolvedValue({ isConnected: true, isInternetReachable: true });
    const c = networkConnectivity();
    expect(c.online).toBeUndefined();
    const seen: (boolean | undefined)[] = [];
    c.subscribe((o) => seen.push(o));
    await new Promise((r) => setImmediate(r));
    expect(c.online).toBe(true);
    emit({ isConnected: true, isInternetReachable: true });
    emit({ isConnected: false });
    emit({ isConnected: false, isInternetReachable: false });
    expect(seen).toEqual([true, false]);
    c.dispose();
  });

  it('keeps one native listener for any number of subscribers and removes it on dispose', () => {
    network.getNetworkStateAsync.mockResolvedValue({});
    const c = networkConnectivity();
    c.subscribe(() => {});
    c.subscribe(() => {});
    expect(network.addNetworkStateListener).toHaveBeenCalledTimes(1);
    c.dispose();
    expect(remove).toHaveBeenCalledTimes(1);
    c.dispose();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('a live event wins over a slower initial read', async () => {
    let resolve!: (s: object) => void;
    network.getNetworkStateAsync.mockReturnValue(new Promise((r) => { resolve = r; }));
    const c = networkConnectivity();
    emit({ isConnected: false });
    resolve({ isConnected: true, isInternetReachable: true });
    await new Promise((r) => setImmediate(r));
    expect(c.online).toBe(false);
    c.dispose();
  });

  it('stays undefined if the initial read fails', async () => {
    network.getNetworkStateAsync.mockRejectedValue(new Error('x'));
    const c = networkConnectivity();
    await new Promise((r) => setImmediate(r));
    expect(c.online).toBeUndefined();
    c.dispose();
  });
});
