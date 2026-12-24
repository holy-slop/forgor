import { addNetworkStateListener, getNetworkStateAsync } from 'expo-network';

import { type Connectivity, ManualConnectivity } from '../data/sync/connectivity';

/**
 * Offline if the device has no connection or the internet is known to be unreachable.
 * Unknown (`undefined`) only while `isConnected` is unknown and nothing says offline.
 */
export function toOnline(state: { isConnected?: boolean; isInternetReachable?: boolean | null }): boolean | undefined {
  if (state.isConnected === false || state.isInternetReachable === false) return false;
  return state.isConnected === undefined ? undefined : true;
}

export interface NetworkConnectivity extends Connectivity {
  /** Removes the native listener. Call once when the owner goes away. */
  dispose(): void;
}

/**
 * Connectivity backed by expo-network. The single native listener is added at creation (not on first
 * subscribe) so `online` stays current for readers who never subscribe; `dispose()` removes it.
 * The initial value comes from getNetworkStateAsync; a live event that arrives first wins over it.
 */
export function networkConnectivity(): NetworkConnectivity {
  const inner = new ManualConnectivity();
  let sawEvent = false;
  let disposed = false;
  const subscription = addNetworkStateListener((state) => {
    sawEvent = true;
    inner.set(toOnline(state));
  });
  getNetworkStateAsync().then(
    (state) => {
      if (!sawEvent && !disposed) inner.set(toOnline(state));
    },
    () => {
      // Stays unknown until the first event.
    },
  );
  return {
    get online() {
      return inner.online;
    },
    subscribe: (listener) => inner.subscribe(listener),
    dispose() {
      if (disposed) return;
      disposed = true;
      subscription.remove();
    },
  };
}
