import type { Tx } from './types';

/**
 * Records where the user wants a list or board (Location), at once: `backend` for that backend,
 * `null` for this device. A device item gets `sync: { backend }` without a remote, so that
 * backend's engine creates it with its contents. A synced item moving to the device keeps its
 * sync and gets `relocating` until its engine has deleted it there (`engine/relocate.ts`); choosing
 * its backend again before then cancels the move. A deleted item, or one already there, is left alone.
 */
export function setLocation(tx: Tx, table: 'lists' | 'boards', id: string, backend: string | null): void {
  const row = tx.raw(table, id);
  if (!row || row.sync?.deleted) return;
  const sync = row.sync;
  if (backend === null) {
    if (sync && !sync.relocating) tx.setSync(table, id, { ...sync, relocating: { from: sync.backend, to: null } });
    return;
  }
  if (!sync) {
    // Created there anew: a `formerRemote` (kept at sign-out) goes, as the item no longer re-links.
    tx.putRow(table, id, { data: row.data, sync: { backend }, ...(row.origin !== undefined ? { origin: row.origin } : {}) } as never);
    return;
  }
  if (sync.relocating && sync.backend === backend) {
    const { relocating: _cancelled, ...rest } = sync;
    tx.setSync(table, id, rest);
  }
}
