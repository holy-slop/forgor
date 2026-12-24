import type { AccountSnapshot, AccountStore } from '../../data/accountStore';
import { planLabelEdit, type DeckApi, type DeckBoard, type DeckBoardController } from '../../data/deck';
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

/** What a tag edit everywhere needs: the lists, the Deck client, recent tags and the boards' controllers. */
export interface TagEditServices {
  store: Pick<AccountStore, 'editTag'>;
  deck: DeckApi;
  meta: LocalMeta;
  /** The board's controller (the account's own, hydrated from its cache: also for a board never opened). */
  boardController(board: DeckBoard): DeckBoardController;
}

/**
 * Renames (to `rename`) or deletes (`rename === null`) the tag in every writable list and on every
 * board, then in the recent tags and labels. Boards are listed again first when possible, so the
 * ones carrying the tag are current. The new name is cleaned like the tag field
 * (`tagRenameTarget`); one that cleans to the tag itself or to nothing writes nothing. Returns how
 * many lists and boards could not be updated (a board counts when the server refused its change;
 * offline its changes wait in its queue and are sent later).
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
  const fresh = await runInSession(deck.session, () => deck.listBoards()).catch(() => undefined);
  const [lists, failedBoards] = await Promise.all([
    store.editTag(from, to), editBoards(boardController, fresh ?? boards, fresh !== undefined, from, to),
  ]);
  await meta.renameRecentTag(from, to).catch(() => {});
  return lists.failedLists.length + failedBoards;
}

/**
 * Queues each board's plan (`planLabelEdit`, label ops) on the board's controller, skipping boards
 * whose labels the user cannot manage, then sends what can go now. A board plans with the `fresh`
 * listing's tags and its queued changes on top; without a fresh listing (offline) with its own view
 * when it was read before (its cache), else with the listing it has. Returns how many boards
 * refused a change.
 */
async function editBoards(
  controllerFor: (board: DeckBoard) => DeckBoardController,
  boards: readonly DeckBoard[],
  fresh: boolean,
  from: string,
  to: string | null,
): Promise<number> {
  const key = tagKey(from);
  const queued: { controller: DeckBoardController; ids: string[] }[] = [];
  for (const listed of boards) {
    if (!listed.canManage || !listed.labels.some((l) => tagKey(l.title) === key)) continue;
    const controller = controllerFor(listed);
    await controller.hydrate();
    const view = controller.getSnapshot();
    const board = fresh ? controller.boardOver(listed)
      : view.loadedOnce ? { ...view.board, canManage: listed.canManage } : listed;
    const ids = controller.queueOps(planLabelEdit(board, from, to));
    if (ids.length) queued.push({ controller, ids });
  }
  await Promise.all(queued.map(({ controller }) => controller.flush()));
  return queued.filter(({ controller, ids }) => controller.getSnapshot().refused.some((r) => ids.includes(r.opId))).length;
}
