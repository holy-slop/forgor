import {
  deckDueInfo,
  mergeScalarField,
  mergeSets,
  mergeTextField,
  sameColor,
  type FieldConflict,
  type MergeResult,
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

/** Same due: both none, or the same instant (a date-only due is that day's local 23:59 instant). */
export function sameDue(a: string | null, b: string | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const ctx = { now: new Date() };
  const x = deckDueInfo(a, ctx);
  const y = deckDueInfo(b, ctx);
  if (!x || !y) return false;
  if (x.allDay || y.allDay) return x.allDay && y.allDay && x.day === y.day;
  return x.instant === y.instant;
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
  const title = mergeTextField('title', 'Title', 'words', base.title, m.title, cloud.title, conflicts);
  const description = mergeTextField('description', 'Description', 'lines', base.description, m.description, cloud.description, conflicts);
  const duedate = mergeScalarField('duedate', 'Due Date', base.duedate, m.duedate, cloud.duedate, conflicts, sameDue);
  const done = mergeDone(base.done, m.done, cloud.done);
  const labels = mergeSets(base.labels, m.labels, cloud.labels);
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
  const title = mergeScalarField('title', 'Name', base.title, mine.title ?? base.title, cloud.title, conflicts);
  const value: T = { ...cloud, title };
  if (cloud.color !== undefined || base.color !== undefined || mine.color !== undefined) {
    value.color = mergeScalarField(
      'color', 'Colour', base.color, mine.color ?? base.color, cloud.color, conflicts, sameColor,
    );
  }
  return { value, conflicts };
}

export function mergeComment(base: string, mine: string, cloud: string): MergeResult<string> {
  const conflicts: FieldConflict[] = [];
  const value = mergeTextField('message', 'Comment', 'words', base, mine, cloud, conflicts);
  return { value, conflicts };
}
