import type { Card, Column, Comment } from '../../../model';
import { createBoardsBackend } from '../../backends/nextcloud/boards';
import { DeckClient, writeCardFields } from '../../deck/client';
import { deckHttpError, type DeckRequest } from '../../deck/transport';
import type { CardRef, CardWriteFields } from '../../deck/types';
import { addComment, createCard, deleteComment, editComment, updateBoard, updateCard } from '../../store/boards';
import type { Row } from '../../store/types';
import { conflictId, type Conflict } from '../../sync/conflicts';
import type { CardSync, CommentSync } from '../types';
import { BACKEND, engineFor, harness, type Harness } from './harness';

const NOW = '2026-12-25T10:00:00.000Z';
const BOARDS = { kind: 'boards' } as const;
const RETRY = { id: 'retry', label: 'Try Again' };
const DISCARD = { id: 'discard', label: 'Discard' };
const DISCARD_MINE = { id: 'discard', label: 'Discard My Change' };
const POST = { id: 'post', label: 'Post as New Comment' };
const UNCERTAIN = 'This comment may already be posted.';
const INTERRUPTED = "Couldn't add a comment. This comment may already be posted. Sending it was interrupted.";
const COPIED = 'Your edit of a comment was also changed elsewhere, so it was posted as a new comment.';

const conflicts = (h: Harness): readonly Conflict[] => h.center.getSnapshot().conflicts;
const option = (option: string) => ({ kind: 'option' as const, option });
const rowsOf = <T>(table: ReadonlyMap<string, Row<T>>, test: (data: T) => boolean) => [...table.entries()].filter(([, r]) => test(r.data));

/** The requests the device sent to Deck since `from` that change something. */
const writes = (h: Harness, from: number) => h.deck.calls.slice(from).filter((call) => !call.startsWith('GET'));
/** The comment listings the device asked for since `from`, by server card id. */
const listings = (h: Harness, from: number) =>
  h.deck.calls.slice(from).flatMap((call) => /^GET ocs:.*\/cards\/(\d+)\/comments/.exec(call)?.slice(1).map(Number) ?? []);
const commentsPath = (card: number) => `ocs:/apps/deck/api/v1.0/cards/${card}/comments`;
const isPost = (card: number) => (req: DeckRequest) => req.method === 'POST' && req.path === `/apps/deck/api/v1.0/cards/${card}/comments`;

/**
 * The board "Plans" with the column "To do" holding the cards "Draft" (my comment "Meet at noon"
 * and Alice's "Looks good") and "Other" (no comments), on the server and (pulled by a pass) on the device.
 */
async function synced() {
  const h = await harness({ deck: true });
  const remote = h.deck.addBoard({ title: 'Plans', color: '0082c9' });
  const todo = h.deck.addStack(remote, { title: 'To do', order: 0 });
  const draft = h.deck.addCard(todo, { title: 'Draft' });
  const other = h.deck.addCard(todo, { title: 'Other' });
  const mineRemote = h.deck.addComment(draft, { message: 'Meet at noon' });
  const theirsRemote = h.deck.addComment(draft, { message: 'Looks good', actorId: 'alice', actorDisplayName: 'Alice' });
  const from = h.deck.calls.length;
  expect(await h.pass()).toEqual([]);
  const firstListings = listings(h, from);
  const id = h.boardId('Plans');
  const tables = () => h.store.getState().tables;
  const cardId = (title: string) => rowsOf(tables().cards, (c: Card) => c.boardId === id && c.title === title)[0]?.[0];
  const columnId = (title: string) => rowsOf(tables().columns, (c: Column) => c.boardId === id && c.title === title)[0][0];
  const commentOf = (message: string) => rowsOf(tables().comments, (c: Comment) => c.message === message)[0]?.[0];
  const syncOf = (comment: string) => tables().comments.get(comment)?.sync as CommentSync | undefined;
  const refOf = (card: number): CardRef => ({ boardId: remote, stackId: h.deck.card(card)!.stackId, cardId: card });
  const cloudEdit = (card: number, fields: Partial<CardWriteFields>) => writeCardFields(h.deckCloud, refOf(card), fields);
  /** The card's comments as another client lists them, oldest first. */
  const cloudComments = async (card: number) => (await h.deckCloud.listComments(refOf(card))).map((c) => c.message).reverse();
  const owner = { kind: 'board' as const, id };
  const conflictOf = (key: string, kind: Conflict['kind']) => conflicts(h).find((c) => c.id === conflictId(owner, key, kind));
  const readOnly = () => conflicts(h).find((c) => c.id === conflictId(BOARDS, id, 'readOnly'));
  return {
    h, id, remote, todo, draft, other, mineRemote, theirsRemote, firstListings, tables, cardId, columnId, commentOf, syncOf, refOf, cloudEdit,
    cloudComments, owner, conflictOf, readOnly,
  };
}

describe('comments', () => {
  it('reads comments of a card whose count changed and of watched cards', async () => {
    const { h, draft, other, mineRemote, theirsRemote, firstListings, tables, cardId, commentOf, cloudEdit } = await synced();
    // The first read lists the comments of the card that has some, not of the other.
    expect(firstListings).toEqual([draft]);
    const card = cardId('Draft');
    const mine = commentOf('Meet at noon');
    const theirs = commentOf('Looks good');
    expect(tables().comments.get(mine)).toEqual({
      data: { id: mine, cardId: card, message: 'Meet at noon', author: 'You', createdAt: expect.any(String), mine: true },
      sync: { backend: BACKEND, remote: { id: mineRemote }, base: { message: 'Meet at noon' } },
      origin: expect.objectContaining({ id: mineRemote }),
    });
    expect(tables().comments.get(theirs)?.data).toEqual(expect.objectContaining({ cardId: card, author: 'Alice', mine: false }));
    expect((tables().comments.get(theirs)?.sync as CommentSync).remote).toEqual({ id: theirsRemote });

    // A comment doesn't move the board's token: the board isn't read, nor the card's comments.
    h.deck.addComment(other, { message: 'Hi', actorId: 'alice' });
    let from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(listings(h, from)).toEqual([]);
    expect(commentOf('Hi')).toBeUndefined();

    // A watched card's comments are read every pass.
    const stop = h.engine.watch(cardId('Other'));
    from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(listings(h, from)).toEqual([other]);
    expect(tables().comments.get(commentOf('Hi'))?.data).toEqual(expect.objectContaining({ cardId: cardId('Other'), message: 'Hi', mine: false }));
    from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(listings(h, from)).toEqual([other]);

    // No longer watched; the board is read again: only the card whose count changed is listed.
    stop();
    h.deck.addComment(draft, { message: 'Done', actorId: 'alice' });
    await cloudEdit(other, { title: 'Other card' });
    from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(listings(h, from)).toEqual([draft]);
    expect(tables().comments.get(commentOf('Done'))?.data.cardId).toBe(card);
    from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(listings(h, from)).toEqual([]);
  });

  it('a comment added offline is posted once online', async () => {
    const { h, draft, tables, cardId, commentOf, syncOf, refOf, cloudComments } = await synced();
    h.goOffline();
    let added = '';
    h.edit((tx) => {
      added = addComment(tx, cardId('Draft'), 'Offline note', NOW);
    });
    expect(await h.pass()).toEqual(['offline']);
    await h.restart();
    expect(tables().comments.get(added)?.data.message).toBe('Offline note');
    h.goOnline();

    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([`POST ${commentsPath(draft)}`]);
    expect(await cloudComments(draft)).toEqual(['Meet at noon', 'Looks good', 'Offline note']);
    const remoteId = (await h.deckCloud.listComments(refOf(draft))).find((c) => c.message === 'Offline note')!.id;
    expect(syncOf(added)).toEqual({ backend: BACKEND, remote: { id: remoteId }, base: { message: 'Offline note' } });
    expect(tables().comments.get(added)?.data).toEqual(expect.objectContaining({ message: 'Offline note', author: 'You', mine: true }));
    expect(commentOf('Offline note')).toBe(added);

    const again = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, again)).toEqual([]);
    expect(rowsOf(tables().comments, (c: Comment) => c.message === 'Offline note')).toHaveLength(1);
  });

  it('a lost comment POST is refused, never resent; Try Again posts once', async () => {
    const { h, draft, tables, cardId, syncOf, cloudComments, readOnly } = await synced();
    let added = '';
    h.edit((tx) => {
      added = addComment(tx, cardId('Draft'), 'Note', NOW);
    });
    // The POST lands, its answer is lost.
    h.deckFaults.after = (req) => (isPost(draft)(req) ? new TypeError('Network request failed') : undefined);
    expect(await h.pass()).toEqual(['offline']);
    h.deckFaults.after = undefined;
    expect(await cloudComments(draft)).toEqual(['Meet at noon', 'Looks good', 'Note']);
    expect(syncOf(added)?.remote).toBeUndefined();
    expect(syncOf(added)?.sent).toEqual({ at: NOW, known: expect.any(Array) });
    expect(syncOf(added)?.refused).toEqual({ message: `${UNCERTAIN} A matching comment appeared.`, attempts: 1 });

    // Never resent on its own.
    let from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    expect(readOnly()).toEqual(expect.objectContaining({
      owner: BOARDS, kind: 'readOnly', options: [RETRY, DISCARD_MINE], detail: expect.objectContaining({ reason: 'refused', texts: expect.arrayContaining(['Note']) }),
    }));
    expect(tables().comments.get(added)?.data.message).toBe('Note');

    // Try Again posts it once more (the user chose to, knowing it may be there already).
    await h.center.resolve(readOnly()!.id, option('retry'));
    from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([`POST ${commentsPath(draft)}`]);
    expect(await cloudComments(draft)).toEqual(['Meet at noon', 'Looks good', 'Note', 'Note']);
    expect(syncOf(added)).toEqual({ backend: BACKEND, remote: { id: expect.any(Number) }, base: { message: 'Note' } });
    expect(readOnly()).toBeUndefined();
    expect(conflicts(h)).toEqual([]);
    from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
  });

  it('a POST the server fails is refused at once with the warning', async () => {
    const { h, draft, cardId, syncOf, cloudComments, readOnly } = await synced();
    let added = '';
    h.edit((tx) => {
      added = addComment(tx, cardId('Draft'), 'Note', NOW);
    });
    h.deckFaults.before = (req) => (isPost(draft)(req) ? deckHttpError(503) : undefined);
    expect(await h.pass()).toEqual([]);
    h.deckFaults.before = undefined;
    expect(syncOf(added)?.refused).toEqual({ message: UNCERTAIN, attempts: 1 });
    expect(readOnly()?.options).toEqual([RETRY, DISCARD_MINE]);
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    expect(await cloudComments(draft)).toEqual(['Meet at noon', 'Looks good']);
  });

  it('discarding a refused comment reads the board again: a card the cloud deleted leaves', async () => {
    const { h, draft, mineRemote, tables, cardId, commentOf, refOf, readOnly } = await synced();
    const card = cardId('Draft');
    const mine = commentOf('Meet at noon');
    h.edit((tx) => editComment(tx, mine, 'Meet at one'));
    h.deckFaults.before = (req) => (req.method === 'PUT' && req.path.endsWith(`/comments/${mineRemote}`) ? deckHttpError(403) : undefined);
    expect(await h.pass()).toEqual([]);
    h.deckFaults.before = undefined;
    expect(readOnly()?.options).toEqual([RETRY, DISCARD_MINE]);
    // The card is deleted in the cloud; the refused edit keeps it here.
    await h.deckCloud.deleteCard(refOf(draft));
    expect(await h.pass()).toEqual([]);
    expect(await h.pass()).toEqual([]);
    expect(tables().cards.has(card)).toBe(true);

    await h.center.resolve(readOnly()!.id, option('discard'));
    expect(await h.pass()).toEqual([]);
    expect(tables().cards.has(card)).toBe(false);
    expect(conflicts(h)).toEqual([]);

    // A refused new comment goes back into the composer: the card stays for that draft and asks (#39).
    const other = await synced();
    const kept = other.cardId('Draft');
    other.h.edit((tx) => {
      addComment(tx, kept, 'Note', NOW);
    });
    other.h.deckFaults.before = (req) => (isPost(other.draft)(req) ? deckHttpError(503) : undefined);
    expect(await other.h.pass()).toEqual([]);
    other.h.deckFaults.before = undefined;
    await other.h.deckCloud.deleteCard(other.refOf(other.draft));
    expect(await other.h.pass()).toEqual([]);
    await other.h.center.resolve(other.readOnly()!.id, option('discard'));
    expect(await other.h.pass()).toEqual([]);
    expect(other.tables().cards.has(kept)).toBe(true);
    expect(conflicts(other.h)).toEqual([expect.objectContaining({ kind: 'editedDeleted', object: expect.objectContaining({ key: kept }), detail: { texts: ['Draft', 'Note'] } })]);
  });

  it("discarding a refused comment puts its text back into the card's empty composer, oldest first", async () => {
    const { h, draft, other, tables, cardId, readOnly } = await synced();
    h.edit((tx) => {
      addComment(tx, cardId('Draft'), 'First', '2026-12-25T10:00:00.000Z');
      addComment(tx, cardId('Draft'), 'Second', '2026-12-25T10:01:00.000Z');
      addComment(tx, cardId('Other'), 'Kept apart', NOW);
    });
    // The Other card's composer already holds text: it stays as it is.
    h.edit((tx) => tx.put('drafts', `comment:${cardId('Other')}`, { key: `comment:${cardId('Other')}`, text: 'Typing', rev: 1 }));
    h.deckFaults.before = (req) => (isPost(draft)(req) || isPost(other)(req) ? deckHttpError(503) : undefined);
    expect(await h.pass()).toEqual([]);
    h.deckFaults.before = undefined;

    await h.center.resolve(readOnly()!.id, option('discard'));
    expect(rowsOf(tables().comments, (c: Comment) => c.mine && !['Meet at noon'].includes(c.message))).toEqual([]);
    expect(tables().drafts.get(`comment:${cardId('Draft')}`)?.data.text).toBe('First\n\nSecond');
    expect(tables().drafts.get(`comment:${cardId('Other')}`)?.data.text).toBe('Typing');
  });

  it('a stamp found at launch refuses the comment with the interrupted text', async () => {
    const { h, draft, cardId, syncOf, cloudComments, readOnly } = await synced();
    let added = '';
    h.edit((tx) => {
      added = addComment(tx, cardId('Draft'), 'Note', NOW);
    });
    // The app stops while the POST is out: its outcome is unknown.
    const serve = h.deck.transport;
    let posting!: () => void;
    const posted = new Promise<void>((resolve) => {
      posting = resolve;
    });
    const spy = jest.spyOn(h.deck, 'transport').mockImplementation((req) => {
      if (!isPost(draft)(req)) return serve(req);
      posting();
      return new Promise(() => undefined);
    });
    void h.pass();
    await posted;
    expect(syncOf(added)?.sent).toEqual({ at: NOW, known: expect.any(Array) });
    await h.restart();
    spy.mockRestore();

    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    expect(syncOf(added)?.refused).toEqual({ message: INTERRUPTED, attempts: 1 });
    expect(readOnly()?.options).toEqual([RETRY, DISCARD_MINE]);
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    expect(await cloudComments(draft)).toEqual(['Meet at noon', 'Looks good']);

    await h.center.resolve(readOnly()!.id, option('retry'));
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([`POST ${commentsPath(draft)}`]);
    expect(await cloudComments(draft)).toEqual(['Meet at noon', 'Looks good', 'Note']);
  });

  it("a stored edit or delete of someone else's comment never goes out and takes the server's text back", async () => {
    const { h, draft, cardId, commentOf, tables, syncOf, cloudComments } = await synced();
    const theirs = commentOf('Looks good');
    // Rows from before the store refused these: a stray edit, then (another card's watch) a delete.
    h.edit((tx) => tx.put('comments', theirs, { ...tx.get('comments', theirs)!.data, message: 'Looks bad' }));
    const stop = h.engine.watch(cardId('Draft'));
    let from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    expect(tables().comments.get(theirs)?.data.message).toBe('Looks good');
    expect(syncOf(theirs)?.base).toEqual({ message: 'Looks good' });

    h.edit((tx) => tx.remove('comments', theirs));
    from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    expect(tables().comments.get(theirs)?.data.message).toBe('Looks good');
    expect(tables().comments.get(theirs)?.sync?.deleted).toBeUndefined();
    stop();
    from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    expect(await cloudComments(draft)).toEqual(['Meet at noon', 'Looks good']);
    expect(conflicts(h)).toEqual([]);
  });

  it("an edit clash keeps the cloud's comment and posts mine as new", async () => {
    const { h, id, draft, mineRemote, tables, cardId, commentOf, syncOf, refOf, cloudComments } = await synced();
    const mine = commentOf('Meet at noon');
    h.edit((tx) => editComment(tx, mine, 'Meet at one'));
    await h.deckCloud.updateComment(refOf(draft), mineRemote, 'Meet at two');

    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([`POST ${commentsPath(draft)}`]);
    expect(await cloudComments(draft)).toEqual(['Meet at two', 'Looks good', 'Meet at one']);
    expect(tables().comments.get(mine)?.data.message).toBe('Meet at two');
    expect(syncOf(mine)).toEqual({ backend: BACKEND, remote: { id: mineRemote }, base: { message: 'Meet at two' } });
    const copy = commentOf('Meet at one');
    expect(tables().comments.get(copy)?.data).toEqual(expect.objectContaining({ cardId: cardId('Draft'), mine: true }));
    expect(syncOf(copy)).toEqual({ backend: BACKEND, remote: { id: expect.any(Number) }, base: { message: 'Meet at one' } });
    expect(h.notices).toEqual([{ listId: id, message: COPIED }]);
    expect(conflicts(h)).toEqual([]);

    // Once: a restart and another pass make no second copy.
    await h.restart();
    const again = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, again)).toEqual([]);
    expect(h.notices).toHaveLength(1);
  });

  it("an edit merges by words with the cloud's and is sent once", async () => {
    const { h, draft, mineRemote, tables, commentOf, syncOf, refOf, cloudComments } = await synced();
    const mine = commentOf('Meet at noon');
    h.edit((tx) => editComment(tx, mine, 'Lunch at noon'));
    await h.deckCloud.updateComment(refOf(draft), mineRemote, 'Meet at noon today');

    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([`PUT ${commentsPath(draft)}/${mineRemote}`]);
    expect(await cloudComments(draft)).toEqual(['Lunch at noon today', 'Looks good']);
    expect(tables().comments.get(mine)?.data.message).toBe('Lunch at noon today');
    expect(syncOf(mine)?.base).toEqual({ message: 'Lunch at noon today' });
    const again = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, again)).toEqual([]);
  });

  it('a comment deleted here is deleted in the cloud; deleted on both sides is done', async () => {
    const { h, draft, mineRemote, tables, commentOf, cloudComments } = await synced();
    const mine = commentOf('Meet at noon');
    h.edit((tx) => deleteComment(tx, mine));
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([`DELETE ${commentsPath(draft)}/${mineRemote}`]);
    expect(await cloudComments(draft)).toEqual(['Looks good']);
    expect(tables().comments.has(mine)).toBe(false);

    // Deleted here and on another device: nothing to send.
    const other = await synced();
    const again = other.commentOf('Meet at noon');
    other.h.edit((tx) => deleteComment(tx, again));
    await other.h.deckCloud.deleteComment(other.refOf(other.draft), other.mineRemote);
    const start = other.h.deck.calls.length;
    expect(await other.h.pass()).toEqual([]);
    expect(writes(other.h, start)).toEqual([]);
    expect(other.tables().comments.has(again)).toBe(false);
    expect(conflicts(other.h)).toEqual([]);
  });

  it('edited here, deleted elsewhere: Post as New Comment (#49)', async () => {
    const { h, draft, mineRemote, tables, commentOf, syncOf, refOf, cloudComments, conflictOf, owner } = await synced();
    const mine = commentOf('Meet at noon');
    h.edit((tx) => editComment(tx, mine, 'Meet at one'));
    await h.deckCloud.deleteComment(refOf(draft), mineRemote);

    let from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    const conflict = conflictOf(mine, 'editedDeleted');
    expect(conflict).toEqual(expect.objectContaining({
      owner, kind: 'editedDeleted', object: { type: 'comment', key: mine, title: 'Comment on \u201cDraft\u201d', where: 'Plans \u203a To do' },
      options: [POST, DISCARD], detail: { texts: ['Meet at one'] },
    }));
    expect(syncOf(mine)?.held).toBe(conflict!.id);

    await h.center.resolve(conflict!.id, option('post'));
    from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([`POST ${commentsPath(draft)}`]);
    expect(await cloudComments(draft)).toEqual(['Looks good', 'Meet at one']);
    expect(tables().comments.get(mine)?.data.message).toBe('Meet at one');
    expect(syncOf(mine)).toEqual({ backend: BACKEND, remote: { id: expect.any(Number) }, base: { message: 'Meet at one' } });
    expect(conflicts(h)).toEqual([]);
  });

  it('edited here, deleted elsewhere: Discard drops my edit (#49)', async () => {
    const { h, draft, mineRemote, tables, commentOf, refOf, conflictOf } = await synced();
    const mine = commentOf('Meet at noon');
    h.edit((tx) => editComment(tx, mine, 'Meet at one'));
    await h.deckCloud.deleteComment(refOf(draft), mineRemote);
    expect(await h.pass()).toEqual([]);

    await h.center.resolve(conflictOf(mine, 'editedDeleted')!.id, option('discard'));
    expect(tables().comments.has(mine)).toBe(false);
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    expect(conflicts(h)).toEqual([]);
  });

  it('a comment on a card deleted in the cloud: Discard (#50)', async () => {
    const { h, draft, tables, cardId, refOf, conflictOf, owner } = await synced();
    const card = cardId('Draft');
    let added = '';
    h.edit((tx) => {
      added = addComment(tx, card, 'Note', NOW);
    });
    await h.deckCloud.deleteCard(refOf(draft));

    let from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    const conflict = conflictOf(added, 'containerGone');
    expect(conflict).toEqual(expect.objectContaining({
      owner, kind: 'containerGone', object: { type: 'comment', key: added, title: 'Comment on \u201cDraft\u201d', where: 'Plans \u203a To do' },
      options: [DISCARD], detail: { texts: ['Note'] },
    }));
    expect(tables().cards.has(card)).toBe(true);

    await h.center.resolve(conflict!.id, option('discard'));
    expect(tables().comments.has(added)).toBe(false);
    from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    // Nothing keeps the card any more: it leaves with the comments the cloud deleted with it.
    expect(tables().cards.has(card)).toBe(false);
    expect(rowsOf(tables().comments, (c: Comment) => c.cardId === card)).toEqual([]);
    expect(conflicts(h)).toEqual([]);
  });

  it('a comment deleted while it waits on #50 leaves with its conflict', async () => {
    const { h, draft, tables, cardId, refOf, conflictOf } = await synced();
    const card = cardId('Draft');
    let added = '';
    h.edit((tx) => {
      added = addComment(tx, card, 'Note', NOW);
    });
    await h.deckCloud.deleteCard(refOf(draft));
    expect(await h.pass()).toEqual([]);
    expect(conflictOf(added, 'containerGone')).toBeDefined();

    h.edit((tx) => deleteComment(tx, added));
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    expect(tables().comments.has(added)).toBe(false);
    expect(conflicts(h)).toEqual([]);
  });

  it('a comment on a held card is sent', async () => {
    const { h, draft, cardId, cloudEdit, cloudComments, conflictOf } = await synced();
    const card = cardId('Draft');
    h.edit((tx) => updateCard(tx, card, { due: '2026-12-30' }));
    await cloudEdit(draft, { duedate: '2026-12-31' });
    expect(await h.pass()).toEqual([]);
    const held = conflictOf(card, 'fields');
    expect(h.store.getState().tables.cards.get(card)?.sync?.held).toBe(held!.id);

    h.edit((tx) => void addComment(tx, card, 'Note', NOW));
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([`POST ${commentsPath(draft)}`]);
    expect(await cloudComments(draft)).toEqual(['Meet at noon', 'Looks good', 'Note']);
    expect(h.store.getState().tables.cards.get(card)?.sync?.held).toBe(held!.id);
  });

  it('a comment waits for its card to be created, then is posted', async () => {
    const { h, remote, todo, tables, columnId, syncOf } = await synced();
    let card = '';
    let added = '';
    h.edit((tx) => {
      card = createCard(tx, columnId('To do'), 'New', {}, NOW);
      added = addComment(tx, card, 'First words', NOW);
    });
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    const remoteCard = (tables().cards.get(card)?.sync as CardSync).remote!.id;
    expect(writes(h, from)).toEqual([`POST /boards/${remote}/stacks/${todo}/cards`, `POST ${commentsPath(remoteCard)}`]);
    expect(syncOf(added)?.remote).toEqual({ id: expect.any(Number) });
  });

  it('a comment added just before Archive is posted before the archive', async () => {
    const { h, id, remote, draft, cardId, cloudComments } = await synced();
    h.edit((tx) => {
      addComment(tx, cardId('Draft'), 'Last words', NOW);
      updateBoard(tx, id, { archived: true });
    });
    const from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([`POST ${commentsPath(draft)}`]);
    expect(h.deck.board(remote)?.archived).toBe(false);

    expect(await h.pass()).toEqual([]);
    expect(h.deck.board(remote)?.archived).toBe(true);
    expect(await cloudComments(draft)).toEqual(['Meet at noon', 'Looks good', 'Last words']);
  });

  it("comments of a card whose create was discarded ask #50 and leave with the board", async () => {
    const { h, id, remote, todo, tables, columnId, commentOf, conflictOf, readOnly } = await synced();
    let card = '';
    let added = '';
    h.edit((tx) => {
      card = createCard(tx, columnId('To do'), 'New card', {}, NOW);
      added = addComment(tx, card, 'Orphan words', NOW);
    });
    // The card's create is refused, and Discard takes the card: the comment asks.
    h.deckFaults.before = (req) => (req.method === 'POST' && req.path === `/boards/${remote}/stacks/${todo}/cards` ? deckHttpError(400) : undefined);
    expect(await h.pass()).toEqual([]);
    h.deckFaults.before = undefined;
    await h.center.resolve(readOnly()!.id, option('discard'));
    let from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    expect(tables().cards.has(card)).toBe(false);
    expect(commentOf('Orphan words')).toBe(added);
    expect(conflictOf(added, 'containerGone')).toEqual(expect.objectContaining({
      kind: 'containerGone', object: { type: 'comment', key: added, title: 'Comment', where: 'Plans' }, options: [DISCARD], detail: { texts: ['Orphan words'] },
    }));

    // The board deleted in the cloud: its pending work counts the comment, and Discard takes it along.
    await h.deckCloud.deleteBoard(remote);
    from = h.deck.calls.length;
    expect(await h.pass()).toEqual([]);
    const gone = conflicts(h).find((c) => c.id === conflictId(BOARDS, id, 'containerGone'));
    expect(gone?.detail?.texts).toEqual(expect.arrayContaining(['Orphan words']));
    await h.center.resolve(gone!.id, option('discard'));
    expect(tables().comments.size).toBe(0);
    expect(conflicts(h)).toEqual([]);
  });

  it('a board without comment support keeps comments local and reads none', async () => {
    const { h, cardId, tables } = await synced();
    h.engine.dispose();
    const boards = createBoardsBackend(new DeckClient(h.deck.transport));
    const engine = engineFor(h, { id: BACKEND, label: 'No comments', boards: { ...boards, supports: { ...boards.supports, comments: false } } });
    let added = '';
    h.edit((tx) => {
      added = addComment(tx, cardId('Draft'), 'Local only', NOW);
    });
    const failures: unknown[] = [];
    const from = h.deck.calls.length;
    for (let i = 0; i < 2; i++) await engine.run({ full: false, edit: false }, (_step, error) => void failures.push(error));
    expect(failures).toEqual([]);
    expect(writes(h, from)).toEqual([]);
    expect(listings(h, from)).toEqual([]);
    expect(h.deck.calls.slice(from).filter((call) => !call.startsWith('GET /boards?'))).toEqual([]);
    expect(tables().comments.get(added)?.data.message).toBe('Local only');
    expect(tables().comments.get(added)?.sync).toBeUndefined();
  });
});
