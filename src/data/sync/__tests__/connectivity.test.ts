import { ManualConnectivity } from '../connectivity';

describe('ManualConnectivity', () => {
  it('starts undefined and notifies only on change', () => {
    const c = new ManualConnectivity();
    const seen: (boolean | undefined)[] = [];
    c.subscribe((o) => seen.push(o));
    expect(c.online).toBeUndefined();
    c.set(undefined);
    c.set(true);
    c.set(true);
    c.set(false);
    c.set(undefined);
    expect(seen).toEqual([true, false, undefined]);
    expect(c.online).toBeUndefined();
  });

  it('stops notifying after unsubscribe', () => {
    const c = new ManualConnectivity();
    const seen: (boolean | undefined)[] = [];
    const off = c.subscribe((o) => seen.push(o));
    c.set(true);
    off();
    c.set(false);
    expect(seen).toEqual([true]);
  });
});
