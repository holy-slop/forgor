import type { AccountSnapshot, AccountStore } from '../../data/accountStore';
import { liveListing, queueTagEdit, type BoardControllerFor, type BoardListing, type DeckApi, type DeckBoard } from '../../data/deck';
import { isTransient } from '../../data/errorText';
import type { LocalMeta } from '../../data/local';
import { runInSession } from '../../data/session';
import { tagKey, tagRenameTarget } from '../../model';

/**
 * What renaming or deleting a tag touches: reminders in writable lists, boards, and the lists and
 * boards that are skipped.
 */
export interface TagScope {
  /** Reminders (open or completed) carrying the tag in lists that can be written. */
  tasks: number;
  /** Boards with a label of that name whose labels can be changed (`canManage`). */
  boards: number;
  /** Read-only lists with reminders carrying the tag: they are left as they are. */
  readOnly: number;
  /** Boards with a label of that name the user cannot manage (shared without MANAGE): left as they are. */
  skippedBoards: number;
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
  const tagged = boards.filter(b => b.labels.some(l => tagKey(l.title) === key));
  const editable = tagged.filter(b => b.canManage).length;
  return { tasks: count, boards: editable, readOnly: skipped.size, skippedBoards: tagged.length - editable };
}

/** The confirmation's copy (spec 7). `to`: the rename's new name, as cleaned (`tagRenameTarget`). */
export function tagConfirmText(kind: 'rename' | 'delete', tag: string, scope: TagScope, to?: string): string {
  const what = kind === 'rename'
    ? `Rename ‘${tag}’${to ? ` to ‘${to}’` : ''} on ${scope.tasks} reminders and ${scope.boards} boards?`
    : `Delete ‘${tag}’ from ${scope.tasks} reminders and ${scope.boards} boards?`;
  const skipped = scope.readOnly + scope.skippedBoards;
  return skipped ? `${what} ${skipped} read-only lists or boards are skipped.` : what;
}

export const tagFailureText = (failed: number) =>
  `${failed} lists or boards couldn’t be updated. Pull to refresh to retry.`;

/** What a tag edit everywhere needs: the lists (and the account's pending tag edits), the Deck client, recent tags and the boards' controllers. */
export interface TagEditServices {
  store: Pick<AccountStore, 'editTag' | 'tagEdits'>;
  deck: DeckApi;
  meta: LocalMeta;
  /** The board's controller (the account's own, hydrated from its cache: also for a board never opened). */
  boardController: BoardControllerFor;
}

/**
 * Renames (to `rename`) or deletes (`rename === null`) the tag in every writable list and on every
 * board (`queueTagEdit`), then in the recent tags and labels. The new name is cleaned like the tag
 * field (`tagRenameTarget`); one that cleans to the tag itself or to nothing writes nothing. Boards
 * are listed again first: with that live listing the edits remembered earlier are planned again
 * first (`PendingTagEdits.replay`). Without one (offline, sign-in or server trouble) the boards plan
 * as last read and the edit is remembered, to be planned again over the next listing; a listing
 * refused for good rejects (after the lists), the boards left alone. Returns how many lists and
 * boards could not be updated (a board counts when the server refused its change; offline its
 * changes wait in its queue and are sent later).
 */
export async function editTagEverywhere(
  { store, deck, meta, boardController }: TagEditServices,
  boards: readonly DeckBoard[],
  from: string,
  rename: string | null,
): Promise<number> {
  let to: string | null = null;
  if (rename !== null) {
    to = tagRenameTarget(from, rename);
    if (!to) return 0; // unchanged, or nothing left once cleaned
  }
  const editBoards = async (): Promise<number> => {
    let listing: BoardListing;
    try {
      listing = await liveListing(() => runInSession(deck.session, () => deck.listBoards()));
    } catch (err) {
      if (!isTransient(err)) throw err;
      const queued = await queueTagEdit(boardController, { cached: boards }, from, to);
      await store.tagEdits.add({ from, to }, { planned: queued.boards > 0 });
      return queued.refused;
    }
    const replayed = await store.tagEdits.replay(listing, boardController);
    return replayed + (await queueTagEdit(boardController, listing, from, to)).refused;
  };
  const [lists, onBoards] = await Promise.all([
    store.editTag(from, to),
    editBoards().then((failed) => ({ failed }), (error: unknown) => ({ error })),
  ]);
  await meta.renameRecentTag(from, to).catch(() => {});
  if ('error' in onBoards) throw onBoards.error;
  return lists.failedLists.length + onBoards.failed;
}
