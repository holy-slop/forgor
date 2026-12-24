import type { Task } from '../model';
import type { KeyValueStore } from './local';
import type { ConflictOwner } from './sync/conflicts';
import type { SyncStore } from './sync/store';

/**
 * Stored moves between lists (transfers.ts). A started or queued move is recorded under
 * `transfer/<id>` in the `SyncStore`; without one it stays in the account's key/value store
 * (`transfer.v1.*`, where earlier versions kept it). With a `SyncStore`, a legacy record is moved
 * there when first read; one that can't be read is reported and dropped.
 */

/** A started or queued move, stored until it is done or refused (`transfer/<id>`). */
export interface TransferRecord {
  from: string;
  to: string;
  rootUid: string;
  /** The planned subtree, parents before children (queued: the part locked in the source). */
  uids: string[];
  /** Where the root landed in the target, once known. */
  url?: string;
  /** `running`: finished by moving the task again. `queued`: made offline, run by `runQueued`. */
  state: 'running' | 'queued';
  /** Queued: position in the queue (FIFO). */
  seq?: number;
  /** Queued: the subtree's local copies, parents first (Restore with My Edits, #22). */
  tasks?: Task[];
  /**
   * Queued and held on the conflict of this kind until it is resolved (transferQueue.ts): the cloud
   * moved the task (to `list`) or deleted it; the move was refused or kept failing (`readOnly`);
   * either while its source list waits to be deleted (`containerDeleteChanged`; `retry`: it kept
   * failing, so Try Again is offered).
   */
  held?: TransferHold;
  /** Queued: runs in a row that stopped on a failure that may pass (not offline or sign-in). */
  attempts?: number;
  /** Queued: the run waited on its source list's own conflict about the root (that list asked first). */
  askedInList?: boolean;
}

export type TransferHold =
  | { kind: 'moveClash'; list: string }
  | { kind: 'editedDeleted' }
  | { kind: 'readOnly' }
  | { kind: 'containerDeleteChanged'; retry?: boolean };

export const TRANSFER_PREFIX = 'transfer/';
/** The record's id (also its conflicts' owner id): from, uid and to. */
export const transferId = (from: string, uid: string, to: string) => [from, uid, to].map(encodeURIComponent).join('/');
export const transferKey = (from: string, uid: string, to: string) => TRANSFER_PREFIX + transferId(from, uid, to);
export const keyOf = (r: TransferRecord) => transferKey(r.from, r.rootUid, r.to);
export const ownerOf = (r: TransferRecord): ConflictOwner => ({ kind: 'transfer', id: transferId(r.from, r.rootUid, r.to) });
const legacyKey = (from: string, uid: string, to: string) => 'transfer.v1.' + JSON.stringify([from, uid, to]);
const INVALID = 'move: an invalid transfer record was dropped';

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((u) => typeof u === 'string');
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** Shape check for a stored record; anything else is reported and left out. */
function isTransferRecord(v: unknown): v is TransferRecord {
  if (!isObject(v)) return false;
  const { from, to, rootUid, uids, url, state, seq, tasks, held, askedInList, attempts } = v;
  if (typeof from !== 'string' || typeof to !== 'string' || typeof rootUid !== 'string' || !isStrings(uids)) return false;
  if (url !== undefined && typeof url !== 'string') return false;
  if (state !== 'running' && state !== 'queued') return false;
  if (seq !== undefined && typeof seq !== 'number') return false;
  if (askedInList !== undefined && typeof askedInList !== 'boolean') return false;
  if (attempts !== undefined && typeof attempts !== 'number') return false;
  if (tasks !== undefined && !(Array.isArray(tasks) && tasks.every((t) => isObject(t) && typeof t.uid === 'string'))) return false;
  return held === undefined || isHold(held);
}

function isHold(v: unknown): v is TransferHold {
  if (!isObject(v)) return false;
  switch (v.kind) {
    case 'moveClash':
      return typeof v.list === 'string';
    case 'editedDeleted':
    case 'readOnly':
      return true;
    case 'containerDeleteChanged':
      return v.retry === undefined || typeof v.retry === 'boolean';
    default:
      return false;
  }
}

/** A legacy `transfer.v1.*` value (`{ uids, url? }`), or undefined when it can't be read. */
function parseLegacy(raw: string): { uids: string[]; url?: string } | undefined {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isObject(value) || !isStrings(value.uids)) return undefined;
  if (value.url !== undefined && typeof value.url !== 'string') return undefined;
  return { uids: value.uids, url: value.url };
}

/** Transfer records: in the `SyncStore` when there is one (legacy records move there on first read), else legacy. */
export class TransferRecords {
  constructor(
    private readonly local: KeyValueStore,
    private readonly log: (message: string) => void,
    private readonly records?: SyncStore
  ) {}

  async read(from: string, uid: string, to: string): Promise<TransferRecord | undefined> {
    if (this.records) {
      const key = transferKey(from, uid, to);
      const stored = await this.records.get<unknown>(key);
      if (stored !== undefined) {
        if (isTransferRecord(stored)) return stored;
        this.log(INVALID);
        await this.records.batch([], [key]);
      }
    }
    const raw = await this.local.get(legacyKey(from, uid, to));
    if (raw === null) return undefined;
    const legacy = parseLegacy(raw);
    if (!legacy) {
      this.log(INVALID);
      await this.local.remove(legacyKey(from, uid, to));
      return undefined;
    }
    const record: TransferRecord = { from, to, rootUid: uid, uids: legacy.uids, url: legacy.url, state: 'running' };
    if (this.records) {
      await this.records.batch([{ key: transferKey(from, uid, to), value: record }]);
      await this.local.remove(legacyKey(from, uid, to));
    }
    return record;
  }

  /** Every record in the `SyncStore` (none without one); unreadable ones are reported and left out. */
  async all(): Promise<TransferRecord[]> {
    if (!this.records) return [];
    const rows = await this.records.scan<unknown>(TRANSFER_PREFIX, { onCorrupt: () => this.log(INVALID) });
    return rows.flatMap((row) => {
      if (isTransferRecord(row.value) && keyOf(row.value) === row.key) return [row.value];
      this.log(INVALID);
      return [];
    });
  }

  /** Stores the record; `replaces` (another key) is removed in the same batch. */
  async write(record: TransferRecord, replaces?: TransferRecord): Promise<void> {
    const { from, rootUid, to, uids, url } = record;
    const old = replaces && keyOf(replaces) !== keyOf(record) ? [keyOf(replaces)] : [];
    if (this.records) await this.records.batch([{ key: keyOf(record), value: record }], old);
    else await this.local.set(legacyKey(from, rootUid, to), JSON.stringify({ uids, url }));
  }

  async remove(from: string, uid: string, to: string): Promise<void> {
    if (this.records) await this.records.batch([], [transferKey(from, uid, to)]);
    // Also with a SyncStore: a migration interrupted after its copy left the legacy record behind.
    await this.local.remove(legacyKey(from, uid, to));
  }
}
