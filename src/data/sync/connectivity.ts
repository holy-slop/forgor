/** Whether the device can reach the network. `undefined` means not known yet. */
export interface Connectivity {
  readonly online: boolean | undefined;
  /** Calls `listener` whenever `online` changes. Returns an unsubscribe function. */
  subscribe(listener: (online: boolean | undefined) => void): () => void;
}

/** A Connectivity driven by hand: the scheduler's default, the platform's wrapper and tests. */
export class ManualConnectivity implements Connectivity {
  private value: boolean | undefined;
  private readonly listeners = new Set<(online: boolean | undefined) => void>();

  constructor(initial?: boolean) {
    this.value = initial;
  }

  get online(): boolean | undefined {
    return this.value;
  }

  set(online: boolean | undefined): void {
    if (online === this.value) return;
    this.value = online;
    for (const listener of [...this.listeners]) listener(online);
  }

  subscribe(listener: (online: boolean | undefined) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
