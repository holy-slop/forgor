import type { TaskListInfo } from '../../data/caldav';
import { tagKey, tagRenameTarget, type Board, type Label, type ListTask } from '../../model';
import type { AccountSource } from '../sources';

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

/** Matched like everywhere else: trimmed, lower case. `labels`: the labels of `boards`. */
export function tagScope(tag: string, { tasks, lists }: { tasks: readonly ListTask[]; lists: readonly TaskListInfo[] },
  boards: readonly Board[], labels: readonly Label[]): TagScope {
  const key = tagKey(tag);
  const readOnly = new Set(lists.filter(l => l.readOnly).map(l => l.url));
  let count = 0;
  const skipped = new Set<string>();
  for (const { listUrl, task } of tasks) {
    if (!task.tags.some(t => tagKey(t) === key)) continue;
    if (readOnly.has(listUrl)) skipped.add(listUrl);
    else count++;
  }
  const tagged = boards.filter(b => labels.some(l => l.boardId === b.id && tagKey(l.title) === key));
  const editable = tagged.filter(b => b.canManage).length;
  return { tasks: count, boards: editable, readOnly: skipped.size, skippedBoards: tagged.length - editable };
}

/** The confirmation's copy. `to`: the rename's new name, as cleaned (`tagRenameTarget`). */
export function tagConfirmText(kind: 'rename' | 'delete', tag: string, scope: TagScope, to?: string): string {
  const what = kind === 'rename'
    ? `Rename ‘${tag}’${to ? ` to ‘${to}’` : ''} on ${scope.tasks} reminders and ${scope.boards} boards?`
    : `Delete ‘${tag}’ from ${scope.tasks} reminders and ${scope.boards} boards?`;
  const skipped = scope.readOnly + scope.skippedBoards;
  return skipped ? `${what} ${skipped} read-only lists or boards are skipped.` : what;
}

/**
 * Renames (to `rename`) or deletes (`rename === null`) the tag on every reminder of the writable
 * lists, on the labels of the boards the user can manage, and in the recent tags
 * (`account.editTag`). The new name is cleaned like the tag field (`tagRenameTarget`); one that
 * cleans to the tag itself or to nothing writes nothing.
 */
export async function editTagEverywhere(account: Pick<AccountSource, 'editTag'>, from: string, rename: string | null) {
  let to: string | null = null;
  if (rename !== null) {
    to = tagRenameTarget(from, rename);
    if (!to) return; // unchanged, or nothing left once cleaned
  }
  await account.editTag(from, to);
}
