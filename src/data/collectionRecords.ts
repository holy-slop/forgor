import { sameColor } from '../model/color';
import { scalar3 } from '../model/merge';
import type { TaskListInfo } from './caldav/collections';

export type ListField = 'displayName' | 'color' | 'icon' | 'order';

/** Local field values; a present key is a change not sent yet. No icon is `''`. */
export interface ListFields {
  displayName?: string;
  color?: string;
  icon?: string;
  order?: number;
}

/** The persisted state of one list (`coll/<encoded url>`). */
export interface CollectionRecord {
  url: string;
  base?: TaskListInfo;
  local?: ListFields;
  op?: 'create' | 'delete';
  /** Queued create: the slug to make it at. */
  slug?: string;
  /** Queued create: a MKCALENDAR was sent (its answer may have been lost). */
  attempted?: boolean;
  /** Fields held on a `fields` conflict, with the values it was found with. */
  held?: Partial<Record<ListField, { base: unknown; cloud: unknown }>>;
  /** Queued delete held on `containerDeleteChanged`. */
  deleteHeld?: boolean;
  /** Delete Anyway: no check before the DELETE. */
  forceDelete?: boolean;
  /** Missing from the last discovery while it had pending work (`containerGone`). */
  gone?: boolean;
  /** Queued create the server refused: not sent again until Try Again (`readOnly` conflict). */
  createRefused?: boolean;
  /** The ctag the list's tasks were last fully loaded at (unknown: never, or the last read failed). */
  loadedCtag?: string;
}

export const PREFIX = 'coll/';

export const keyOf = (url: string) => PREFIX + encodeURIComponent(url);
const isRecordValue = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** A stored value is a usable record. */
export function valid(v: unknown): v is CollectionRecord {
  if (!isRecordValue(v) || typeof v.url !== 'string') return false;
  if (v.base !== undefined && (!isRecordValue(v.base) || typeof v.base.url !== 'string' || typeof v.base.displayName !== 'string')) return false;
  if (v.local !== undefined && !isRecordValue(v.local)) return false;
  if (v.held !== undefined && !isRecordValue(v.held)) return false;
  return v.op === undefined || v.op === 'create' || v.op === 'delete';
}

export function fieldOf(info: TaskListInfo | undefined, field: ListField): unknown {
  if (field === 'displayName') return info?.displayName;
  if (field === 'order') return info?.order;
  return info?.[field] ?? '';
}

/** Two values of the field are the same (colours by `sameColor`, none and empty alike). */
export function same(field: ListField, a: unknown, b: unknown): boolean {
  if (field === 'color') return sameColor(a as string | undefined, b as string | undefined) || (!a && !b);
  return a === b;
}

export function hasLocal(rec: CollectionRecord): boolean {
  return !!rec.local && Object.keys(rec.local).length > 0;
}

/** The list as shown: its base with the local fields over it (undefined: not shown). */
export function viewOf(rec: CollectionRecord): TaskListInfo | undefined {
  if (rec.gone || rec.op === 'delete') return undefined;
  if (!rec.base && rec.op !== 'create') return undefined;
  const local = rec.local ?? {};
  const info: TaskListInfo = rec.base
    ? { ...rec.base }
    : { url: rec.url, displayName: local.displayName ?? '', serverDisplayName: local.displayName, readOnly: !!rec.createRefused };
  if (local.displayName !== undefined) info.displayName = local.displayName;
  if (local.color !== undefined) info.color = local.color || undefined;
  if (local.icon !== undefined) info.icon = local.icon || undefined;
  if (local.order !== undefined) info.order = local.order;
  return info;
}

/**
 * Three-way merge of the record's local fields with the cloud's (base: the record's base): a
 * field changed on both sides to different values is held (`held`); order never conflicts, the
 * local one wins (#27). Returns whether the record changed.
 */
export function mergeFields(rec: CollectionRecord, cloud: TaskListInfo): boolean {
  if (!rec.local) return false;
  const before = JSON.stringify([rec.local, rec.held]);
  for (const field of Object.keys(rec.local) as ListField[]) {
    if (rec.held?.[field]) continue; // its conflict decides
    const base = fieldOf(rec.base, field);
    const mine = rec.local[field];
    const theirs = fieldOf(cloud, field);
    if (field === 'order') {
      if (same(field, mine, theirs)) delete rec.local.order; // #27: local wins otherwise
      continue;
    }
    const { value, conflict } = scalar3<unknown>(base, mine, theirs, (a, b) => same(field, a, b));
    if (conflict) {
      rec.held = { ...rec.held, [field]: { base, cloud: theirs } };
    } else if (same(field, value, theirs)) {
      delete rec.local[field];
    }
  }
  return JSON.stringify([rec.local, rec.held]) !== before;
}
