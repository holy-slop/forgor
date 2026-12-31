import type { FormerRemote, SyncMeta, TableName, Tx } from './types';

/**
 * Records where the user wants a list or board (Location), at once: `backend` for that backend,
 * `null` for this device. A device item gets `sync: { backend }` without a remote, so that
 * backend's engine creates it with its contents (or, kept at sign-out from it, re-links it, #54).
 * A synced item moving to the device keeps its
 * sync and gets `relocating` until its engine has deleted it there (`engine/relocate.ts`); choosing
 * its backend again before then cancels the move. Once its delete was sent (`relocating.sent`) the
 * server may not have it any more, so cancelling keeps a marker (`relocating.back`) until the next
 * listing settles it; choosing this device again then resumes the move. A deleted item, or one
 * already there, is left alone. `told`: what the question before a board's move said goes with it (`Relocating.told`).
 */
export function setLocation(tx: Tx, table: 'lists' | 'boards', id: string, backend: string | null, told?: readonly string[]): void {
  const row = tx.raw(table, id);
  if (!row || row.sync?.deleted) return;
  const sync = row.sync;
  const said = told ? { told: [...told] } : {};
  if (backend === null) {
    if (sync && !sync.relocating) {
      const { stays: _stays, staysShared: _staysShared, ...rest } = sync; // a new try: what was said of the last one is over
      tx.setSync(table, id, { ...rest, relocating: { from: sync.backend, to: null, ...said } });
    }
    else if (sync?.relocating?.back) tx.setSync(table, id, { ...sync, relocating: { from: sync.backend, to: null, sent: true, ...said } });
    return;
  }
  if (!sync) {
    // Created there anew. A `formerRemote` (kept at sign-out) of that backend stays with the
    // create: its next listing re-links the item when its server copy is still there (#54);
    // another backend's goes, as the item no longer re-links.
    placeOn(tx, table, id, backend, row.formerRemote?.backend === backend);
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

/**
 * The device row becomes a create on `backend` (its contents too, once that engine sees it): data
 * and origin stay, and with `former` its `formerRemote` (a kept item moved back, `setLocation`).
 */
export function placeOn(tx: Tx, table: TableName, id: string, backend: string, former = false): void {
  const row = tx.raw(table, id);
  if (!row) return;
  tx.putRow(table, id, {
    data: row.data, sync: { backend },
    ...(row.origin !== undefined ? { origin: row.origin } : {}),
    ...(former && row.formerRemote ? { formerRemote: movedBack(row.formerRemote) } : {}),
  } as never);
}

/**
 * A kept item's `formerRemote` once the user chose its backend again: a move to this device it
 * remembers ends as `moveEnded` ends one (gone, or the `back` marker once its delete was sent), so
 * re-linking never resumes a move the user took back.
 */
function movedBack(former: FormerRemote): FormerRemote {
  if (!former.relocating) return former;
  const { relocating: _relocating, ...rest } = former;
  const ended = moveEnded({ backend: former.backend, relocating: former.relocating });
  return ended.relocating ? { ...rest, relocating: ended.relocating } : rest;
}

/**
 * The list or board deleted here (a tombstone while synced). A refusal of an earlier change of it
 * (a rename, say) no longer applies, nor its failed attempts: the delete is a new change, sent and
 * refused on its own. So is what was said of an earlier try (`stays`).
 */
export function removeContainer(tx: Tx, table: 'lists' | 'boards', id: string): void {
  const sync = tx.raw(table, id)?.sync;
  if (sync && !sync.deleted && (sync.refused || sync.attempts !== undefined || sync.stays)) {
    const { refused: _refused, attempts: _attempts, stays: _stays, staysShared: _staysShared, ...rest } = sync;
    tx.setSync(table, id, rest);
  }
  tx.remove(table, id);
}
