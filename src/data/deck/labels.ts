import { tagKey } from '../../model';
import { runInSession } from '../session';
import type { DeckApi, DeckBoard, DeckLabel } from './types';

/**
 * Renames (`to`) or deletes (`to === null`) the tag on every board that has it as a label, matched
 * by trimmed lower-case title. Per board:
 * - delete: `deleteLabel` (Deck takes it off every card);
 * - rename: `updateLabel` of the label, keeping its id and colour; a case-only rename is a rename;
 * - merge, when the board already has another label named `to` (by key): every card carrying the
 *   old label gets the existing one (`assignLabel`, a no-op on cards that have it), then the old
 *   label is deleted. The existing label keeps its spelling.
 * Several labels on one board matching `from` (titles differing in case) all end up as one.
 * Boards without the tag get no request. Nor do boards carrying it where the user cannot manage
 * labels (`canManage` false: shared without MANAGE, which Deck would refuse every time): they are in
 * `skippedBoards` (their ids), not failures. A board whose requests fail is in `failedBoards` (its
 * id) and the others go on; `boards` counts the boards changed. Archived cards are not listed by
 * Deck, so a merge does not move them to the existing label.
 */
export async function editLabelEverywhere(
  api: DeckApi,
  boards: readonly DeckBoard[],
  from: string,
  to: string | null
): Promise<{ boards: number; failedBoards: number[]; skippedBoards: number[] }> {
  const key = tagKey(from);
  const target = to === null ? null : to.trim();
  const failedBoards: number[] = [];
  const skippedBoards: number[] = [];
  let changed = 0;
  if (!key || target === '') return { boards: 0, failedBoards, skippedBoards };
  const call = <T>(request: () => Promise<T>) => runInSession(api.session, request);
  for (const board of boards) {
    const sources = board.labels.filter((l) => tagKey(l.title) === key);
    if (!sources.length) continue;
    if (!board.canManage) {
      skippedBoards.push(board.id);
      continue;
    }
    try {
      const first = sources.find((l) => l.title.trim() === from.trim()) ?? sources[0];
      if (await editBoard(api, call, board, [first, ...sources.filter((l) => l !== first)], target)) changed++;
    } catch {
      failedBoards.push(board.id);
    }
  }
  return { boards: changed, failedBoards, skippedBoards };
}

async function editBoard(
  api: DeckApi,
  call: <T>(request: () => Promise<T>) => Promise<T>,
  board: DeckBoard,
  sources: readonly DeckLabel[],
  to: string | null
): Promise<boolean> {
  if (to === null) {
    for (const label of sources) await call(() => api.deleteLabel(board.id, label.id));
    return true;
  }
  // The label that stays: one already named `to` exactly, else another label with its key (merge),
  // else a source renamed (the one spelled like the tag first).
  let keep = board.labels.find((l) => l.title === to)
    ?? board.labels.find((l) => !sources.includes(l) && tagKey(l.title) === tagKey(to));
  let wrote = false;
  if (!keep) {
    keep = sources[0];
    const renamed = keep;
    await call(() => api.updateLabel(board.id, renamed.id, { title: to }));
    wrote = true;
  }
  const merged = sources.filter((l) => l !== keep);
  if (!merged.length) return wrote;
  const target = keep;
  const stacks = await call(() => api.listStacks(board.id));
  for (const stack of stacks) {
    for (const card of stack.cards) {
      if (!card.labels.some((l) => merged.some((m) => m.id === l.id))) continue;
      await call(() => api.assignLabel({ boardId: board.id, stackId: card.stackId, cardId: card.id }, target.id));
    }
  }
  for (const label of merged) await call(() => api.deleteLabel(board.id, label.id));
  return true;
}
