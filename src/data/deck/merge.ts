import {
  deckDueInfo,
  mergeText,
  sameColor,
  scalar3,
  type FieldConflict,
  type MergeResult,
  type TextUnit,
} from '../../model';
import type { DeckCard } from './types';

/** The card fields Forgor edits (and merges); everything else comes from the cloud version (#42). */
export type CardFields = {
  title: string;
  description: string;
  duedate: string | null;
  done: string | null;
  labels: number[];
};

export function cardFields(card: DeckCard): CardFields {
  return {
    title: card.title,
    description: card.description,
    duedate: card.duedate,
    done: card.done,
    labels: card.labels.map((l) => l.id),
  };
}

/** Text three-way: a one-sided change wins, otherwise a text merge, otherwise a conflict (mine kept). */
function textField(
  field: string,
  label: string,
  unit: TextUnit,
  base: string,
  mine: string,
  cloud: string,
  conflicts: FieldConflict[],
): string {
  const simple = scalar3(base, mine, cloud);
  if (!simple.conflict) return simple.value;
  const { merged, hunks } = mergeText(base, mine, cloud, unit);
  if (merged !== undefined) return merged;
  conflicts.push({ field, label, type: 'text', unit, base, mine, cloud, hunks });
  return mine;
}

function scalarField<T>(
  field: string,
  label: string,
  base: T,
  mine: T,
  cloud: T,
  conflicts: FieldConflict[],
  equal?: (a: T, b: T) => boolean,
): T {
  const r = scalar3(base, mine, cloud, equal);
  if (r.conflict) conflicts.push({ field, label, type: 'scalar', base, mine, cloud });
  return r.value;
}

/** Same due: both none, or the same instant (a date-only due is that day's local 23:59 instant). */
function sameDue(a: string | null, b: string | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const ctx = { now: new Date() };
  const x = deckDueInfo(a, ctx);
  const y = deckDueInfo(b, ctx);
  if (!x || !y) return false;
  if (x.allDay || y.allDay) return x.allDay && y.allDay && x.day === y.day;
  return x.instant === y.instant;
}

/** Set merge by id: base minus removals plus additions; cloud order first, then my additions. */
function mergeIds(base: number[], mine: number[], cloud: number[]): number[] {
  const same = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => v === b[i]);
  if (same(mine, base) || same(mine, cloud)) return [...cloud];
  if (same(cloud, base)) return [...mine];
  const baseIds = new Set(base);
  const mineIds = new Set(mine);
  const out = cloud.filter((id) => !(baseIds.has(id) && !mineIds.has(id)));
  const seen = new Set(out);
  for (const id of mine) {
    if (baseIds.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** Done is a boolean three-way by truthiness; it never conflicts. */
function mergeDone(base: string | null, mine: string | null, cloud: string | null): string | null {
  // Mine left done as it was: the cloud's state and timestamp stand.
  if (!!mine === !!base) return cloud;
  // Both sides are done now (mine completed, the cloud too): keep the cloud's timestamp.
  if (mine && cloud) return cloud;
  // Mine flipped it and the cloud did not end up in the same state: mine wins.
  return mine;
}

/** Fields absent from `mine` are unchanged by the local edit. Done never conflicts. */
export function mergeCard(base: CardFields, mine: Partial<CardFields>, cloud: CardFields): MergeResult<CardFields> {
  const conflicts: FieldConflict[] = [];
  const m = { ...base, ...mine };
  const title = textField('title', 'Title', 'words', base.title, m.title, cloud.title, conflicts);
  const description = textField('description', 'Description', 'lines', base.description, m.description, cloud.description, conflicts);
  const duedate = scalarField('duedate', 'Due Date', base.duedate, m.duedate, cloud.duedate, conflicts, sameDue);
  const done = mergeDone(base.done, m.done, cloud.done);
  const labels = mergeIds(base.labels, m.labels, cloud.labels);
  return { value: { title, description, duedate, done, labels }, conflicts };
}

/**
 * Board, column or tag: name and colour are scalars; every other field is the cloud's. A field
 * absent from `mine` means unchanged, so clearing a field (undefined) cannot be expressed.
 */
export function mergeNamed<T extends { title: string; color?: string }>(
  base: T,
  mine: Partial<T>,
  cloud: T,
): MergeResult<T> {
  const conflicts: FieldConflict[] = [];
  const title = scalarField('title', 'Name', base.title, mine.title ?? base.title, cloud.title, conflicts);
  const value: T = { ...cloud, title };
  if (cloud.color !== undefined || base.color !== undefined || mine.color !== undefined) {
    value.color = scalarField(
      'color', 'Colour', base.color, mine.color ?? base.color, cloud.color, conflicts, sameColor,
    );
  }
  return { value, conflicts };
}

export function mergeComment(base: string, mine: string, cloud: string): MergeResult<string> {
  const conflicts: FieldConflict[] = [];
  const value = textField('message', 'Comment', 'words', base, mine, cloud, conflicts);
  return { value, conflicts };
}
