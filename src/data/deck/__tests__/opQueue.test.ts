import { HttpError, OfflineError } from '../../errors';
import { OpConflict } from '../conflicts';
import { SkipOp, UncertainPost } from '../executor';
import { classifyFailure, MAX_ATTEMPTS, OpQueue, shownOp } from '../opQueue';
import { withOpId, type DeckOp, type NewDeckOp } from '../ops';
import { DeckRefusal } from '../transport';

/** Decision 10 (docs/conflicts.md) as data: what a failed op does next, and the queue's refuse/retry/discard. */

const board = { id: 1, title: 'Board', color: '0082c9', archived: false, labels: [], canManage: true };
const op = (body: NewDeckOp, extra: Partial<DeckOp> = {}): DeckOp => ({ ...withOpId(body, 'op-1'), ...extra } as DeckOp);
const rename = (extra: Partial<DeckOp> = {}) => op({ kind: 'renameStack', stackId: 10, base: 'a', title: 'b' }, extra);

describe('classifyFailure', () => {
  it('offline, sign-in and cancelled wait without counting an attempt', () => {
    expect(classifyFailure(rename({ attempts: 2 }), new OfflineError())).toMatchObject({ kind: 'wait', attempts: 2, reason: 'Could not reach the server.' });
    expect(classifyFailure(rename(), new HttpError('x', 401))).toMatchObject({ kind: 'wait', attempts: 0 });
  });

  it('server trouble counts an attempt; the last one refuses', () => {
    expect(classifyFailure(rename(), new HttpError('x', 503))).toMatchObject({ kind: 'wait', attempts: 1 });
    expect(classifyFailure(rename({ attempts: MAX_ATTEMPTS - 1 }), new HttpError('x', 503)))
      .toMatchObject({ kind: 'refuse', attempts: MAX_ATTEMPTS, reason: 'The server refused the request (HTTP 503).' });
  });

  it('a 4xx and a readable Deck refusal refuse at once', () => {
    expect(classifyFailure(rename(), new HttpError('x', 400))).toMatchObject({ kind: 'refuse', attempts: 1 });
    expect(classifyFailure(rename(), new DeckRefusal('This board is archived.'))).toMatchObject({ kind: 'refuse', reason: 'This board is archived.' });
  });

  it('a conflict holds, a skipped op goes', () => {
    const draft = { kind: 'fields' as const, object: { type: 'stack' as const, id: 10, title: 'b' } };
    expect(classifyFailure(rename(), new OpConflict(draft))).toEqual({ kind: 'conflict', draft });
    expect(classifyFailure(rename(), new SkipOp())).toEqual({ kind: 'skip' });
  });

  it('comments wait like any op; a POST that may have landed is refused with its warning at once', () => {
    const comment = op({ kind: 'addComment', cardId: 1, message: 'hi', draftRev: 0 });
    expect(classifyFailure(op({ kind: 'deleteComment', cardId: 1, commentId: 2 }), new OfflineError())).toMatchObject({ kind: 'wait' });
    expect(classifyFailure(comment, new HttpError('x', 503))).toMatchObject({ kind: 'wait', attempts: 1 });
    expect(classifyFailure(comment, new UncertainPost('This comment may already be posted. Could not reach the server.')))
      .toEqual({ kind: 'refuse', reason: 'This comment may already be posted. Could not reach the server.', category: 'uncertain', attempts: 0 });
  });
});

describe('OpQueue', () => {
  function queue() {
    const stored: string[] = [];
    const dropped: string[] = [];
    const q = new OpQueue({
      resolveId: (id) => id, stored: (id) => stored.push(id), dropConflict: (id) => dropped.push(id),
      draftFailed: () => {}, hasDraft: () => false,
    });
    return { q, stored, dropped };
  }

  it('refuse, retry and discard (with the ops that need the discarded create)', () => {
    const { q } = queue();
    const create = q.push({ kind: 'createStack', tempId: -1, title: 'New', order: 2 });
    const into = q.push({ kind: 'createCard', tempId: -2, stackId: -1, title: 'n', order: 0, fields: {} });
    q.refuse(create, 'Couldn\'t add the column "New". Nope.', 1);
    expect(q.get(create.opId)).toMatchObject({ refused: 'Couldn\'t add the column "New". Nope.', attempts: 1 });
    expect(q.retry(create.opId)).toBe(true);
    expect(q.get(create.opId)).toMatchObject({ attempts: 0 });
    expect(q.get(create.opId)?.refused).toBeUndefined();
    expect(q.retry(create.opId)).toBe(false); // not refused
    expect(q.discard(create.opId)).toBe(true);
    expect(q.get(into.opId)).toBeUndefined();
    expect(q.length).toBe(0);
  });

  it('an add is stamped before its POST; Retry and a failure before the POST take the stamp off', () => {
    const { q } = queue();
    const empty = { board: { id: 1, title: 'B', color: '0082c9', archived: false, labels: [], canManage: true }, stacks: [] };
    const add = q.push({ kind: 'addComment', cardId: 5, message: 'hi', draftRev: 1 });
    expect(q.unstamped(add)).toBe(true);
    q.stamp(add, empty, new Date(0));
    expect(q.get(add.opId)?.sent).toEqual({ at: new Date(0).toISOString(), known: [] });
    expect(q.unstamped(q.get(add.opId)!)).toBe(false);
    q.unstamp(q.get(add.opId)!);
    expect(q.get(add.opId)?.sent).toBeUndefined();
    q.stamp(q.get(add.opId)!, empty, new Date(0));
    q.refuse(q.get(add.opId)!, 'Couldn\'t add a comment. This comment may already be posted.', 0);
    q.retry(add.opId);
    expect(q.get(add.opId)?.sent).toBeUndefined();
  });

  it('a removed held op ends its conflict; orphan holds are released', () => {
    const { q, dropped } = queue();
    const a = q.push({ kind: 'renameStack', stackId: 10, base: 'a', title: 'b' });
    const b = q.push({ kind: 'renameStack', stackId: 20, base: 'c', title: 'd' });
    q.hold(a.opId, 'c-a');
    q.hold(b.opId, 'c-b');
    expect(q.releaseOrphans((id) => id === 'c-a')).toBe(1);
    expect(q.get(b.opId)?.hold).toBeUndefined();
    q.discard(a.opId);
    expect(dropped).toEqual(['c-a']);
  });

  it('a waiting board removal is not shown (the board stays usable for Retry and Discard)', () => {
    const none = new Set<string>();
    expect(shownOp(op({ kind: 'archiveBoard', base: board }), none)).toBe(true);
    expect(shownOp(op({ kind: 'archiveBoard', base: board }), new Set(['op-1']))).toBe(false);
    expect(shownOp(rename({ refused: 'no' }), new Set(['op-1']))).toBe(true);
  });

  it('a board removal behind a refused op waits unshown; once nothing is before it, it shows', () => {
    const { q } = queue();
    const view = { board, stacks: [] };
    const edit = q.push({ kind: 'renameStack', stackId: 10, base: 'a', title: 'b' });
    q.refuse(edit, 'no', 1);
    const archive = q.push({ kind: 'archiveBoard', base: board });
    expect(shownOp(q.get(archive.opId)!, q.waiting(view))).toBe(false);
    q.discard(edit.opId);
    expect(shownOp(q.get(archive.opId)!, q.waiting(view))).toBe(true);
  });
});
