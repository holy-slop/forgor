import type { FieldConflict } from '../model/merge';
import { hasLocal, viewOf, type CollectionRecord, type ListField } from './collectionRecords';
import type { ListWork } from './collections';
import { errorCategory } from './errorText';
import {
  conflictId, type Conflict, type ConflictCenter, type ConflictOption, type ConflictReason,
} from './sync/conflicts';

export const OWNER = { kind: 'collections' } as const;
const LABELS: Record<ListField, string> = { displayName: 'Name', color: 'Colour', icon: 'Icon', order: 'Order' };
const KINDS = ['fields', 'containerGone', 'containerDeleteChanged', 'readOnly'] as const;

/**
 * The conflicts a list should have now (docs/conflicts.md #26–#30), from its record (undefined:
 * none) and its task work: held fields (`fields`), a held delete (`containerDeleteChanged`), a
 * refused create (`readOnly`), a list gone with pending work (`containerGone`), and a read-only
 * list with pending work, refused task writes or unreadable task records (`readOnly`).
 */
export function desiredConflicts(url: string, rec: CollectionRecord | undefined, workOf: () => ListWork): Omit<Conflict, 'detectedAt'>[] {
  if (!rec) return [];
  const title = (viewOf(rec) ?? rec.base)?.displayName ?? '';
  const make = (kind: Conflict['kind'], extra: Partial<Conflict>): Omit<Conflict, 'detectedAt'> => ({
    id: conflictId(OWNER, url, kind), owner: OWNER, object: { type: 'list', key: url, title, where: 'Lists' }, kind, ...extra,
  });
  const out: Omit<Conflict, 'detectedAt'>[] = [];
  const held = Object.entries(rec.held ?? {}) as [ListField, { base: unknown; cloud: unknown }][];
  if (held.length) {
    const fields: FieldConflict[] = held.map(([field, { base, cloud }]) => ({
      field, label: LABELS[field], type: 'scalar', base, mine: rec.local?.[field], cloud,
    }));
    out.push(make('fields', { fields }));
  }
  if (rec.deleteHeld) {
    out.push(make('containerDeleteChanged', {
      options: [{ id: 'delete', label: 'Delete Anyway' }, { id: 'keep', label: 'Keep List' }],
    }));
  }
  const work = workOf();
  const discard = { id: 'discard', label: 'Discard' };
  const retry = { id: 'retry', label: 'Try Again' };
  if (rec.createRefused) {
    // The list's name and its tasks' titles, to Copy before a Discard.
    const name = rec.local?.displayName?.trim();
    out.push(make('readOnly', {
      options: [retry, discard], detail: { texts: [...(name ? [name] : []), ...work.texts], reason: 'createRefused' },
    }));
  }
  if (rec.op) return out;
  const texts = work.texts.length ? { detail: { texts: work.texts } } : {};
  if (rec.gone) {
    if (work.pending > 0 || hasLocal(rec)) {
      out.push(make('containerGone', {
        options: [{ id: 'recreate', label: 'Recreate List' }, { id: 'discard', label: 'Discard' }], ...texts,
      }));
    }
    return out;
  }
  // `reason`: which of these it is, for the editor's copy.
  const readOnly = (options: ConflictOption[], reason: ConflictReason) =>
    make('readOnly', { options, detail: { ...(work.texts.length ? { texts: work.texts } : {}), reason } });
  if (rec.base?.readOnly && work.pending > 0) out.push(readOnly([discard], 'becameReadOnly'));
  else if (work.refused > 0) out.push(readOnly([retry, discard], 'refused'));
  else if (work.unreadable > 0) out.push(readOnly([discard], 'unreadable'));
  return out;
}

/**
 * Keeps the `ConflictCenter` in line with each list's desired conflicts: records, updates or drops
 * them, one write after another. What was last stored per conflict is remembered, so unchanged
 * conflicts aren't rewritten; a failed write is logged and the conflict is recorded again later.
 */
export class CollectionConflictWrites {
  /** Conflict writes, in order (failures are logged; the conflict is recorded again later). */
  private writes: Promise<void> = Promise.resolve();
  /** What was last stored per conflict id (signature), so unchanged conflicts aren't rewritten. */
  private readonly recorded = new Map<string, string>();

  constructor(private readonly center: ConflictCenter, private readonly log: (message: string) => void) {}

  /** Records, updates or drops the list's conflicts to match `wanted`. */
  sync(url: string, wanted: Omit<Conflict, 'detectedAt'>[]) {
    const center = this.center;
    for (const kind of KINDS) {
      const id = conflictId(OWNER, url, kind);
      const want = wanted.find((c) => c.kind === kind);
      const signature = want && JSON.stringify(want);
      if (signature === this.recorded.get(id) && center.has(id) === !!want) continue;
      this.recorded.delete(id);
      this.queue(async () => {
        if (!want) {
          await center.drop(id);
          return;
        }
        const current = center.getSnapshot().conflicts.find((c) => c.id === id);
        // A live "mine" keeps the conflict (and a resolve in progress still removes it); other
        // changes replace it.
        const sameShape = current && current.kind === 'fields' &&
          JSON.stringify(current.fields?.map((f) => f.field)) === JSON.stringify(want.fields?.map((f) => f.field));
        if (sameShape) await center.update(id, { object: want.object, fields: want.fields });
        else await center.record(want);
        this.recorded.set(id, signature!);
      });
    }
  }

  private queue(write: () => Promise<void>) {
    this.writes = this.writes.then(write).catch((err) => this.log(`conflict write failed: ${errorCategory(err)}`));
  }

  /** Resolves when every conflict write made so far has finished. */
  settled(): Promise<void> {
    return this.writes;
  }
}
