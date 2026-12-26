import type { SyncMeta, TableName, Tx } from './types';

/**
 * Records where the user wants a list or board (Location), at once: `backend` for that backend,
 * `null` for this device. A device item gets `sync: { backend }` without a remote, so that
 * backend's engine creates it with its contents. A synced item moving to the device keeps its
 * sync and gets `relocating` until its engine has deleted it there (`engine/relocate.ts`); choosing
 * its backend again before then cancels the move. Once its delete was sent (`relocating.sent`) the
 * server may not have it any more, so cancelling keeps a marker (`relocating.back`) until the next
 * listing settles it; choosing this device again then resumes the move. A deleted item, or one
 * already there, is left alone.
 */
export function setLocation(tx: Tx, table: 'lists' | 'boards', id: string, backend: string | null): void {
  const row = tx.raw(table, id);
  if (!row || row.sync?.deleted) return;
  const sync = row.sync;
  if (backend === null) {
    if (sync && !sync.relocating) tx.setSync(table, id, { ...sync, relocating: { from: sync.backend, to: null } });
    else if (sync?.relocating?.back) tx.setSync(table, id, { ...sync, relocating: { from: sync.backend, to: null, sent: true } });
    return;
  }
  if (!sync) {
    // Created there anew: a `formerRemote` (kept at sign-out) goes, as the item no longer re-links.
    placeOn(tx, table, id, backend);
    return;
  }
  if (sync.relocating && sync.backend === backend) tx.setSync(table, id, moveEnded(sync));
}

/**
 * The sync of a list or board whose move to the device ends (moved back, Keep It, Discard My
 * Change): without `relocating`, or, once its delete was sent, with only the marker that it was
 * moved back (`back`), as the server may not have it any more.
 */
export function moveEnded(sync: SyncMeta): SyncMeta {
  const { relocating, ...rest } = sync;
  return relocating?.sent ? { ...rest, relocating: { from: relocating.from, to: null, sent: true, back: true } } : rest;
}

/** The device row becomes a create on `backend` (its contents too, once that engine sees it): data and origin stay. */
export function placeOn(tx: Tx, table: TableName, id: string, backend: string): void {
  const row = tx.raw(table, id);
  if (row) tx.putRow(table, id, { data: row.data, sync: { backend }, ...(row.origin !== undefined ? { origin: row.origin } : {}) } as never);
}
