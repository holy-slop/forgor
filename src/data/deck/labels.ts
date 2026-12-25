import { tagKey } from '../../model';
import type { DeckBoard, DeckLabel } from './types';

/** One label change on a board: a rename (`patch.title`, from `base`) or a delete. */
export type LabelOp =
  | { kind: 'updateLabel'; labelId: number; base: DeckLabel; patch: { title: string } }
  | { kind: 'deleteLabel'; labelId: number };

/**
 * The label ops that rename (`to`) or delete (`to === null`) a tag on one board ("rename or
 * delete a tag everywhere", docs/architecture.md, "Architecture and data flow"). Labels match
 * `from` by `tagKey` (trimmed, lower case); several labels matching it (titles differing in case)
 * all end up as one.
 *
 * - delete: a `deleteLabel` per matching label (Deck takes it off every card);
 * - rename: an `updateLabel` of the label spelled like `from` (else the first match), keeping its id
 *   and colour; a case-only rename is a rename;
 * - merge, when the board already has another label named `to` (exactly, else by key): each
 *   matching label is renamed onto that name, and whoever applies the ops merges it into that label
 *   (#45: the cards carrying it, as the cloud has them then, get the other label, then it is
 *   deleted). The existing label keeps its spelling.
 *
 * Nothing is planned for a board without the tag, nor for one whose labels the user cannot manage
 * (`canManage` false: shared without MANAGE, which Deck would refuse every time). Archived cards are
 * not listed by Deck, so a merge does not move them to the existing label.
 */
export function planLabelEdit(board: DeckBoard, from: string, to: string | null): LabelOp[] {
  const key = tagKey(from);
  const target = to === null ? null : to.trim();
  if (!key || target === '' || !board.canManage) return [];
  const matching = board.labels.filter((l) => tagKey(l.title) === key);
  if (!matching.length) return [];
  const first = matching.find((l) => l.title.trim() === from.trim()) ?? matching[0];
  const sources = [first, ...matching.filter((l) => l !== first)];
  if (target === null) return sources.map((l) => ({ kind: 'deleteLabel', labelId: l.id }));
  // The label that stays: one already named `to` exactly, else another label with its key (merge),
  // else a source renamed (the one spelled like the tag first).
  const keep = board.labels.find((l) => l.title === target)
    ?? board.labels.find((l) => !sources.includes(l) && tagKey(l.title) === tagKey(target))
    ?? sources[0];
  const rename = (label: DeckLabel): LabelOp => ({ kind: 'updateLabel', labelId: label.id, base: label, patch: { title: target } });
  const merges = sources.filter((l) => l !== keep).map(rename);
  if (!sources.includes(keep) || keep.title === target) return merges;
  // The kept label is renamed as well. With a new key it goes first, so the others find it by its
  // new name; for a case-only change it goes last, as until then the others share its key.
  return tagKey(target) === key ? [...merges, rename(keep)] : [rename(keep), ...merges];
}
