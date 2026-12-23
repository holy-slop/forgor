import type { AccountSnapshot, AccountStore } from '../../data/accountStore';
import { editLabelEverywhere, type DeckApi, type DeckBoard } from '../../data/deck';
import type { LocalMeta } from '../../data/local';
import { runInSession } from '../../data/session';
import { tagKey } from '../../model';

/** What renaming or deleting a tag touches: reminders in writable lists, boards, skipped lists. */
export interface TagScope {
  /** Reminders (open or completed) carrying the tag in lists that can be written. */
  tasks: number;
  /** Boards with a label of that name. */
  boards: number;
  /** Read-only lists with reminders carrying the tag: they are left as they are. */
  readOnly: number;
}

/** Matched like everywhere else: trimmed, lower case. */
export function tagScope(tag: string, { tasks, lists }: Pick<AccountSnapshot, 'tasks' | 'lists'>,
  boards: readonly DeckBoard[]): TagScope {
  const key = tagKey(tag);
  const readOnly = new Set(lists.filter(l => l.readOnly).map(l => l.url));
  let count = 0;
  const skipped = new Set<string>();
  for (const { listUrl, task } of tasks) {
    if (!task.tags.some(t => tagKey(t) === key)) continue;
    if (readOnly.has(listUrl)) skipped.add(listUrl);
    else count++;
  }
  return { tasks: count, boards: boards.filter(b => b.labels.some(l => tagKey(l.title) === key)).length, readOnly: skipped.size };
}

/** The confirmation's copy (spec 7). */
export function tagConfirmText(kind: 'rename' | 'delete', tag: string, scope: TagScope): string {
  const what = kind === 'rename'
    ? `Rename ‘${tag}’ on ${scope.tasks} reminders and ${scope.boards} boards?`
    : `Delete ‘${tag}’ from ${scope.tasks} reminders and ${scope.boards} boards?`;
  return scope.readOnly ? `${what} ${scope.readOnly} read-only lists are skipped.` : what;
}

export const tagFailureText = (failed: number) =>
  `${failed} lists or boards couldn’t be updated. Pull to refresh to retry.`;

/**
 * Renames (`to`) or deletes (`to === null`) the tag in every writable list and on every board,
 * then in the recent tags and labels. Boards are read again first, so label ids are current.
 * Returns how many lists and boards could not be updated.
 */
export async function editTagEverywhere(
  { store, deck, meta }: { store: Pick<AccountStore, 'editTag'>; deck: DeckApi; meta: LocalMeta },
  boards: readonly DeckBoard[],
  from: string,
  to: string | null,
): Promise<number> {
  const fresh = await runInSession(deck.session, () => deck.listBoards()).catch(() => boards);
  const [lists, labels] = await Promise.all([store.editTag(from, to), editLabelEverywhere(deck, fresh, from, to)]);
  await meta.renameRecentTag(from, to).catch(() => {});
  return lists.failedLists.length + labels.failedBoards.length;
}
