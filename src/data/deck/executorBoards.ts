import { sameColor } from '../../model';
import { DELETE_CHANGED, OpConflict } from './conflicts';
import { missing, sinceStamp, type Op, type Run } from './executorRun';
import { mergeNamed } from './merge';
import { removeBoardState, withBoard, type Commit } from './transforms';

/** The board ops (executor.ts): update, archive, delete and create. */

/** #47: name and colour three-way; only changed fields are sent (the PUT takes the others from the read). */
export async function updateBoard(run: Run, op: Op<'updateBoard'>): Promise<Commit> {
  const fresh = await run.board();
  const { value, conflicts } = mergeNamed(op.base, op.patch, fresh);
  if (conflicts.length) {
    throw new OpConflict({ kind: 'fields', object: { type: 'board', id: fresh.id, title: fresh.title, where: 'Boards' }, fields: conflicts });
  }
  const patch = {
    ...(value.title !== fresh.title ? { title: value.title } : {}),
    ...(!sameColor(value.color, fresh.color) ? { color: value.color } : {}),
  };
  if (!Object.keys(patch).length) return (s) => withBoard(s, fresh);
  const board = await run.api.updateBoard(run.boardId, patch, fresh);
  return (s) => withBoard(s, board);
}

/** #47: cards the cloud added since (not in `cards`) ask first; a board gone already is done. */
export async function removeBoard(run: Run, op: Op<'archiveBoard' | 'deleteBoard'>): Promise<Commit> {
  const archive = op.kind === 'archiveBoard';
  const done: Commit = (s) => removeBoardState(s, archive);
  const fresh = await run.fetchBoard();
  // Deleted in the cloud (or, for an archive, archived there): done.
  if (!fresh || (archive && fresh.archived)) return done;
  if (!fresh.archived && op.cards && !op.force) {
    const known = new Set(op.cards.map(run.ctx.resolveId));
    const added = (await run.stacks()).flatMap((s) => s.cards).filter((c) => !known.has(c.id));
    if (added.length) {
      throw new OpConflict({
        kind: 'containerDeleteChanged', object: { type: 'board', id: fresh.id, title: fresh.title, where: 'Boards' },
        options: DELETE_CHANGED(archive ? 'Archive' : 'Delete', 'Board'),
        detail: { affected: added.map((c) => c.title), keys: added.map((c) => String(c.id)) },
      });
    }
  }
  try {
    if (archive) await run.api.updateBoard(run.boardId, { archived: true }, fresh);
    else await run.api.deleteBoard(run.boardId);
  } catch (err) {
    if (!missing(err) || !fresh.archived) throw err;
  }
  return done;
}

/** Created by the board-list owner; a create sent before adopts a new board with its title and colour. */
export async function createBoard(run: Run, op: Op<'createBoard'>): Promise<Commit> {
  const { ctx } = run;
  if (op.sent) {
    const known = new Set(op.sent.known);
    const boards = await run.api.listBoards();
    const recent = sinceStamp(op.sent);
    const found = boards.find((b) =>
      !known.has(b.id) && !ctx.taken?.(b.id) && b.title === op.title && sameColor(b.color, op.color) && recent(b.lastModified));
    if (found) {
      ctx.created?.(op.tempId, found.id);
      return (s) => s;
    }
  }
  const board = await run.api.createBoard({ title: op.title, color: op.color });
  ctx.created?.(op.tempId, board.id);
  return (s) => s;
}
