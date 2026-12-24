/**
 * The quiet status line above a screen's rows (docs/behaviour-rules.md, "Offline is quiet"): the device
 * store's trouble first (`storage`: sending waits until it is resolved, online too), then being
 * offline. `offline` is the one source of the offline state: the sync scheduler's (the account
 * store's flag follows it, `AccountStore.followSync`). Empty: no line.
 */
export function statusLines({ offline, waiting, storage }: { offline: boolean; waiting: number; storage?: string }): string[] {
  const lines: string[] = [];
  if (storage) lines.push(storage);
  if (offline) lines.push(waiting > 0 ? `Offline · ${waiting} change${waiting === 1 ? '' : 's'} waiting` : 'Offline');
  return lines;
}
