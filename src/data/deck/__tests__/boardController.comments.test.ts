import { OfflineError } from '../../errors';
import { ConflictCenter, type Conflict } from '../../sync/conflicts';
import { MemorySyncStore } from '../../sync/store';
import { DeckBoardController, type DeckBoardControllerOptions } from '../boardController';
import { commentsPrefix, opPrefix, type StoredOp } from '../boardRecords';
import { MemoryDeckServer } from '../memoryServer';
import { MemoryDeckStore } from '../memoryStore';
import type { DeckBoard, DeckComment } from '../types';
import { DeckGate } from './helpers/gates';

/**
 * D4: comments go through the board's persisted queue (docs/architecture.md, "Architecture and data
 * flow" and "Local storage": `comments/<board>/<card>`), so they work offline and merge or
 * conflict as docs/conflicts.md says (#49, #50). A POST whose delivery is uncertain is never sent
 * again by itself.
 */

const NOW = new Date('2026-12-15T12:00:00Z');

/** Waits (a few turns at most) until `done` holds. */
const until = async (done: () => boolean) => {
  for (let i = 0; i < 50 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 0));
  expect(done()).toBe(true);
};

const settle = async () => {
  for (let i = 0; i < 3; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

async function world() {
  let offline = false;
  const gate = new DeckGate();
  const server = new MemoryDeckServer({
    user: { uid: 'alice', displayName: 'Alice' },
    now: () => NOW,
    beforeRequest: async (req) => {
      if (offline) throw new OfflineError();
      await gate.beforeRequest(req);
    },
  });
  const B = server.addBoard({ title: 'Board', color: '0082C9' });
  const todo = server.addStack(B, { title: 'To do', order: 0 });
  const a = server.addCard(todo, { title: 'Buy milk', order: 0 });
  const b = server.addCard(todo, { title: 'b', order: 1 });
  const records = new MemorySyncStore();
  const conflicts = new ConflictCenter(records, () => NOW);
  const [board] = await new MemoryDeckStore(server).listBoards();
  /** Another client (the Deck web app). */
  const cloud = new MemoryDeckStore(server);
  const ref = (card: number) => ({ boardId: B, stackId: server.card(card)!.stackId, cardId: card });
  /** A controller as the app makes one after a (re)start: a fresh client over the same server and records. */
  const open = (options: DeckBoardControllerOptions = {}, api = new MemoryDeckStore(server), shown: DeckBoard = board) =>
    new DeckBoardController(api, shown, { records, conflicts, now: () => NOW, ...options });
  const loaded = async (api?: MemoryDeckStore) => {
    const ctl = open({}, api);
    await ctl.hydrate();
    await ctl.refresh();
    return ctl;
  };
  const posts = () => server.calls.filter((c) => c.startsWith('POST') && c.includes('/comments'));
  const only = (kind?: Conflict['kind']): Conflict => {
    const list = conflicts.getSnapshot().conflicts.filter((x) => !kind || x.kind === kind);
    expect(list).toHaveLength(1);
    return list[0];
  };
  return {
    server, gate, records, conflicts, cloud, B, todo, a, b, ref, open, loaded, posts, only,
    goOffline: () => { offline = true; },
    goOnline: () => { offline = false; },
  };
}

/** The card's comment messages on the server, oldest first. */
function serverComments(server: MemoryDeckServer, card: number): string[] {
  const all = (server as unknown as { comments: Map<number, { cardId: number; message: string; id: number }> }).comments;
  return [...all.values()].filter((c) => c.cardId === card).sort((x, y) => x.id - y.id).map((c) => c.message);
}

/** The card's comments as shown: message and state ('' when listed and settled). */
const shown = (ctl: DeckBoardController, card: number) =>
  ctl.commentView(card).rows.map((r) => [r.message, r.queued?.state ?? '']);

describe('comments through the queue', () => {
  it('a comment added offline shows queued, survives a restart and is sent once online', async () => {
    const w = await world();
    const first = await w.loaded();
    w.server.addComment(w.a, { message: 'earlier' });
    await first.listComments(w.a);
    w.goOffline();
    first.setCommentDraft(w.a, 'hi');
    expect(await first.writeComment(w.a, { kind: 'add', message: 'hi' })).toBe(true);
    await first.flush();
    // The composer is free again: the text is in the queue.
    expect(first.commentDraft(w.a)).toBe('');
    expect(shown(first, w.a)).toEqual([['earlier', ''], ['hi', 'waiting']]);
    expect(first.getSnapshot()).toMatchObject({ pending: 1, refused: [] });
    expect(first.getSnapshot().notice).toBeUndefined();
    // An unsent draft on another card is kept too.
    first.setCommentDraft(w.b, 'not yet');
    await first.persisted();
    expect((await w.records.scan<StoredOp>(opPrefix(w.B))).map((r) => r.value.op.kind)).toEqual(['addComment']);
    expect((await w.records.scan(commentsPrefix(w.B))).length).toBe(2);
    first.dispose();

    // Restart, still offline: the last listing and the queued comment show; the draft is back.
    const second = w.open();
    await second.hydrate();
    expect(shown(second, w.a)).toEqual([['earlier', ''], ['hi', 'waiting']]);
    expect(second.commentDraft(w.b)).toBe('not yet');
    // Listing offline gives the last listing instead of failing.
    expect((await second.listComments(w.a)).map((c) => c.message)).toEqual(['earlier']);
    expect(w.posts()).toEqual([]);

    w.goOnline();
    await second.flush();
    expect(serverComments(w.server, w.a)).toEqual(['earlier', 'hi']);
    expect(w.posts()).toHaveLength(1);
    // Posted: it shows as listed straight away, and the count follows.
    expect(shown(second, w.a)).toEqual([['earlier', ''], ['hi', '']]);
    expect(second.card(w.a)?.commentsCount).toBe(2);
    expect(second.getSnapshot().pending).toBe(0);
    await second.flush();
    expect(w.posts()).toHaveLength(1);
  });

  it('edits and deletes made offline show at once and are sent once online', async () => {
    const w = await world();
    const ctl = await w.loaded();
    const one = w.server.addComment(w.a, { message: 'one' });
    const two = w.server.addComment(w.a, { message: 'two' });
    await ctl.listComments(w.a);
    w.goOffline();
    expect(await ctl.writeComment(w.a, { kind: 'edit', id: one, base: 'one', message: 'one!' })).toBe(true);
    expect(await ctl.writeComment(w.a, { kind: 'delete', id: two })).toBe(true);
    await ctl.flush();
    expect(shown(ctl, w.a)).toEqual([['one!', 'waiting']]);
    expect(ctl.getSnapshot().pending).toBe(2);
    w.goOnline();
    await ctl.flush();
    expect(serverComments(w.server, w.a)).toEqual(['one!']);
    expect(shown(ctl, w.a)).toEqual([['one!', '']]);
  });

  it('a comment waits behind an offline card write instead of being dropped, then both go', async () => {
    const w = await world();
    const ctl = await w.loaded();
    w.goOffline();
    ctl.updateCard(w.a, { title: 'x' });
    await ctl.flush();
    expect(await ctl.writeComment(w.a, { kind: 'add', message: 'hi' })).toBe(true);
    await ctl.flush();
    expect(ctl.getSnapshot().pending).toBe(2);
    expect(ctl.getSnapshot().notice).toBeUndefined();
    w.goOnline();
    await ctl.flush();
    expect(w.server.card(w.a)?.title).toBe('x');
    expect(serverComments(w.server, w.a)).toEqual(['hi']);
  });

  it('a comment on a card held on a conflict is queued and sent (comments stand apart from card edits)', async () => {
    const w = await world();
    const ctl = await w.loaded();
    await w.cloud.updateCard(await w.cloud.readCard(w.ref(w.a)), {
      title: 'Buy soy milk', description: '', duedate: null, done: null,
    });
    ctl.updateCard(w.a, { title: 'Buy oat milk' });
    await ctl.flush();
    await settle();
    expect(ctl.getSnapshot().held).toEqual([w.a]);
    expect(await ctl.writeComment(w.a, { kind: 'add', message: 'still here' })).toBe(true);
    await ctl.flush();
    expect(serverComments(w.server, w.a)).toEqual(['still here']);
    expect(ctl.getSnapshot().notice).toBeUndefined();
    expect(ctl.getSnapshot().pending).toBe(1);
  });
});

describe('#49 own comment edited on two devices', () => {
  it('merges word changes made on both sides', async () => {
    const w = await world();
    const ctl = await w.loaded();
    const id = w.server.addComment(w.a, { message: 'one two three' });
    await ctl.listComments(w.a);
    await w.cloud.updateComment(w.ref(w.a), id, 'one two three four');
    await ctl.writeComment(w.a, { kind: 'edit', id, base: 'one two three', message: 'zero one two three' });
    await ctl.flush();
    expect(serverComments(w.server, w.a)).toEqual(['zero one two three four']);
    expect(shown(ctl, w.a)).toEqual([['zero one two three four', '']]);
    expect(w.conflicts.getSnapshot().conflicts).toEqual([]);
  });

  it('an overlapping edit records a text conflict; an edited text resolves it', async () => {
    const w = await world();
    const ctl = await w.loaded();
    const id = w.server.addComment(w.a, { message: 'one two three' });
    await ctl.listComments(w.a);
    await w.cloud.updateComment(w.ref(w.a), id, 'one 2 three');
    await ctl.writeComment(w.a, { kind: 'edit', id, base: 'one two three', message: 'one TWO three' });
    await ctl.flush();
    await settle();
    const conflict = w.only('fields');
    expect(conflict).toMatchObject({
      owner: { kind: 'board', id: w.B },
      object: { type: 'comment', key: String(id), where: 'Board › To do' },
      fields: [{ field: 'message', type: 'text', base: 'one two three', mine: 'one TWO three', cloud: 'one 2 three' }],
    });
    expect(serverComments(w.server, w.a)).toEqual(['one 2 three']);
    expect(shown(ctl, w.a)).toEqual([['one TWO three', 'held']]);
    await w.conflicts.resolve(conflict.id, { kind: 'fields', choices: { message: { text: 'one zwei three' } } });
    await ctl.flush();
    expect(serverComments(w.server, w.a)).toEqual(['one zwei three']);
    expect(w.conflicts.getSnapshot().conflicts).toEqual([]);
    expect(ctl.getSnapshot().pending).toBe(0);
  });

  it('edited here and deleted elsewhere: editedDeleted; Post as New Comment posts my text', async () => {
    const w = await world();
    const ctl = await w.loaded();
    const id = w.server.addComment(w.a, { message: 'one' });
    await ctl.listComments(w.a);
    await w.cloud.deleteComment(w.ref(w.a), id);
    await ctl.writeComment(w.a, { kind: 'edit', id, base: 'one', message: 'one!' });
    await ctl.flush();
    await settle();
    const conflict = w.only('editedDeleted');
    expect(conflict).toMatchObject({
      object: { type: 'comment', key: String(id) },
      options: [{ id: 'post' }, { id: 'discard' }],
      detail: { texts: ['one!'] },
    });
    await w.conflicts.resolve(conflict.id, { kind: 'option', option: 'post' });
    await ctl.flush();
    expect(serverComments(w.server, w.a)).toEqual(['one!']);
    expect(ctl.getSnapshot().pending).toBe(0);
  });

  it('a delete of a comment the cloud deleted too is done quietly', async () => {
    const w = await world();
    const ctl = await w.loaded();
    const id = w.server.addComment(w.a, { message: 'one' });
    await ctl.listComments(w.a);
    await w.cloud.deleteComment(w.ref(w.a), id);
    await ctl.writeComment(w.a, { kind: 'delete', id });
    await ctl.flush();
    expect(ctl.getSnapshot()).toMatchObject({ pending: 0, refused: [] });
    expect(w.conflicts.getSnapshot().conflicts).toEqual([]);
    expect(shown(ctl, w.a)).toEqual([]);
  });
});

describe('#50 new comment on a card deleted in the cloud', () => {
  it('records containerGone with the text to Copy; nothing is posted; Discard drops it', async () => {
    const w = await world();
    const ctl = await w.loaded();
    await w.cloud.deleteCard(w.ref(w.a));
    await ctl.writeComment(w.a, { kind: 'add', message: 'hello there' });
    await ctl.flush();
    await settle();
    const conflict = w.only('containerGone');
    expect(conflict).toMatchObject({
      owner: { kind: 'board', id: w.B },
      object: { type: 'comment' },
      options: [{ id: 'discard', label: 'Discard' }],
      detail: { texts: ['hello there'] },
    });
    expect(w.posts()).toEqual([]);
    expect(ctl.getSnapshot().pending).toBe(1);
    await w.conflicts.resolve(conflict.id, { kind: 'option', option: 'discard' });
    await ctl.flush();
    expect(ctl.getSnapshot().pending).toBe(0);
    expect(w.posts()).toEqual([]);
  });
});

describe('uncertain delivery', () => {
  it('a transport failure on the POST holds the comment with the warning: never resent by itself, not adopted', async () => {
    const w = await world();
    const api = new MemoryDeckStore(w.server);
    const ctl = await w.loaded(api);
    // The POST lands, its answer is lost.
    const post = api.createComment.bind(api);
    jest.spyOn(api, 'createComment').mockImplementationOnce(async (ref, message) => {
      await post(ref, message);
      throw new OfflineError();
    });
    ctl.setCommentDraft(w.a, 'once');
    expect(await ctl.writeComment(w.a, { kind: 'add', message: 'once' })).toBe(true);
    await ctl.flush();
    expect(ctl.commentDraft(w.a)).toBe('');
    const [refused] = ctl.getSnapshot().refused;
    expect(refused.message).toMatch(/^Couldn't add a comment\. This comment may already be posted\./);
    expect(ctl.getSnapshot().notice).toContain('may already be posted');
    expect(shown(ctl, w.a)).toEqual([['once', 'refused']]);
    // Not sent again by a flush or a refresh, and not adopted although a matching comment exists.
    await ctl.refresh();
    await ctl.flush();
    expect(serverComments(w.server, w.a)).toEqual(['once']);
    expect(ctl.getSnapshot().refused).toHaveLength(1);
    // Retry is the user's explicit resend.
    ctl.retryOp(refused.opId);
    await ctl.flush();
    expect(serverComments(w.server, w.a)).toEqual(['once', 'once']);
    expect(ctl.getSnapshot()).toMatchObject({ pending: 0, refused: [] });
  });

  it('a POST cut short by a restart is refused after it: posted once, never sent again by itself', async () => {
    const w = await world();
    const api = new MemoryDeckStore(w.server);
    const first = await w.loaded(api);
    // The POST lands; the app is closed before its answer comes back, so the records still have the op.
    const post = api.createComment.bind(api);
    jest.spyOn(api, 'createComment').mockImplementationOnce(async (ref, message) => {
      await post(ref, message);
      return new Promise<never>(() => undefined);
    });
    await first.writeComment(w.a, { kind: 'add', message: 'once' });
    await until(() => w.posts().length === 1);
    await first.persisted();
    first.dispose();

    const second = w.open();
    await second.hydrate();
    await second.flush();
    expect(w.posts()).toHaveLength(1);
    expect(serverComments(w.server, w.a)).toEqual(['once']);
    const [refused] = second.getSnapshot().refused;
    expect(refused.message).toMatch(/^Couldn't add a comment\. This comment may already be posted\./);
    expect(shown(second, w.a)).toEqual([['once', 'refused']]);
    // Retry is the explicit resend.
    second.retryOp(refused.opId);
    await second.flush();
    expect(serverComments(w.server, w.a)).toEqual(['once', 'once']);
    expect(second.getSnapshot()).toMatchObject({ pending: 0, refused: [] });
  });

  it('Discard of a refused comment puts its text back in an empty composer, never over a new draft', async () => {
    const w = await world();
    const ctl = await w.loaded();
    w.gate.fail({ method: 'POST' }, 'offline');
    await ctl.writeComment(w.a, { kind: 'add', message: 'first' });
    await ctl.flush();
    ctl.discardOp(ctl.getSnapshot().refused[0].opId);
    expect(ctl.commentDraft(w.a)).toBe('first');
    ctl.setCommentDraft(w.a, 'second');
    w.gate.fail({ method: 'POST' }, 'offline');
    await ctl.writeComment(w.a, { kind: 'add', message: 'second' });
    await ctl.flush();
    ctl.setCommentDraft(w.a, 'typing');
    ctl.discardOp(ctl.getSnapshot().refused[0].opId);
    expect(ctl.commentDraft(w.a)).toBe('typing');
  });

  it('a refused comment survives a restart, still refused', async () => {
    const w = await world();
    const ctl = await w.loaded();
    w.gate.fail({ method: 'POST' }, 'offline');
    await ctl.writeComment(w.a, { kind: 'add', message: 'once' });
    await ctl.flush();
    await ctl.persisted();
    expect(ctl.getSnapshot().refused).toHaveLength(1);
    ctl.dispose();
    const again = w.open();
    await again.hydrate();
    await again.flush();
    expect(again.getSnapshot().refused).toHaveLength(1);
    expect(w.posts()).toHaveLength(1);
    // Discard gives it up.
    again.discardOp(again.getSnapshot().refused[0].opId);
    expect(again.getSnapshot().pending).toBe(0);
    expect(shown(again, w.a)).toEqual([]);
  });
});

describe('the listing and texts that would be lost', () => {
  it('a listing answered late does not replace a newer one', async () => {
    const w = await world();
    const api = new MemoryDeckStore(w.server);
    const ctl = await w.loaded(api);
    let answer!: (comments: DeckComment[]) => void;
    jest.spyOn(api, 'listComments').mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const older = ctl.listComments(w.a);
    await until(() => answer !== undefined);
    w.server.addComment(w.a, { message: 'new' });
    await ctl.listComments(w.a);
    answer([]);
    expect((await older).map((c) => c.message)).toEqual(['new']);
    expect(shown(ctl, w.a)).toEqual([['new', '']]);
  });

  it('a listing answered after a sent change is kept when the card had no listing yet', async () => {
    const w = await world();
    const api = new MemoryDeckStore(w.server);
    const ctl = await w.loaded(api);
    const list = api.listComments.bind(api);
    let answer!: () => void;
    jest.spyOn(api, 'listComments').mockImplementationOnce((ref) => new Promise((resolve) => {
      answer = () => resolve(list(ref));
    }));
    const first = ctl.listComments(w.a);
    await until(() => answer !== undefined);
    await ctl.writeComment(w.a, { kind: 'add', message: 'hi' });
    await ctl.flush();
    answer();
    await first;
    expect(ctl.commentView(w.a).listed).toBe(true);
    expect(shown(ctl, w.a)).toEqual([['hi', '']]);
  });

  it('a late listing kept for want of one is listed again: a comment sent meanwhile shows', async () => {
    const w = await world();
    const api = new MemoryDeckStore(w.server);
    const ctl = await w.loaded(api);
    const list = api.listComments.bind(api);
    let answer!: () => void;
    // The listing is read before the comment is posted, and answered after.
    jest.spyOn(api, 'listComments').mockImplementationOnce(async (ref) => {
      const before = await list(ref);
      return new Promise((resolve) => { answer = () => resolve(before); });
    });
    const first = ctl.listComments(w.a);
    await until(() => answer !== undefined);
    await ctl.writeComment(w.a, { kind: 'add', message: 'hi' });
    await ctl.flush();
    answer();
    await first;
    await until(() => shown(ctl, w.a).length === 1);
    expect(shown(ctl, w.a)).toEqual([['hi', '']]);
  });

  it('discarding a card never created keeps its comments: each asks on its own (#50) with its text to Copy', async () => {
    const w = await world();
    const ctl = await w.loaded();
    w.gate.fail({ method: 'POST', path: /\/cards$/ }, 400);
    const card = ctl.createCard(w.todo, 'New card');
    await ctl.writeComment(card, { kind: 'add', message: 'about the new card' });
    await ctl.flush();
    const [refused] = ctl.getSnapshot().refused;
    expect(refused.message).toMatch(/New card/);
    ctl.discardOp(refused.opId);
    await ctl.flush();
    await settle();
    expect(w.only('containerGone')).toMatchObject({ object: { type: 'comment' }, detail: { texts: ['about the new card'] } });
    expect(w.posts()).toEqual([]);
  });

  it('a board gone in the cloud offers the unsent composer drafts for Copy too; Discard forgets them', async () => {
    const w = await world();
    const ctl = await w.loaded();
    ctl.setCommentDraft(w.b, 'half a thought');
    ctl.updateCard(w.a, { title: 'x' });
    await w.cloud.deleteBoard(w.B);
    await ctl.flush();
    await settle();
    const conflict = w.only('containerGone');
    expect(conflict.detail?.texts).toEqual(['x', 'half a thought']);
    await w.conflicts.resolve(conflict.id, { kind: 'option', option: 'discard' });
    await settle();
    expect(ctl.commentDraft(w.b)).toBe('');
    await ctl.persisted();
    expect(await w.records.scan(commentsPrefix(w.B))).toEqual([]);
  });
});
