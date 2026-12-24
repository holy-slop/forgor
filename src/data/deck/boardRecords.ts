import { errorCategory } from '../errorText';
import { CorruptRecordError, type SyncStore } from '../sync/store';
import { WriteBehind, type Timers } from '../sync/writeBehind';
import type { StoredComments } from './comments';
import { tempIds, type DeckOp, type DeckOpKind } from './ops';
import type { BoardState } from './transforms';
import type { DeckBoard, DeckStack } from './types';

/**
 * A board controller's records in the `SyncStore` (spec "Persistence (SyncStore)"):
 *
 * - `board/<id>`: the confirmed `{ board, stacks }`, written on each confirmed commit or refresh, so
 *   the board shows offline. It is only a cache: one that can't be read is ignored.
 * - `deckop/<boardId>/<seq>`: each queued op with its notice wording, in queue order (`seq` padded to
 *   10 digits). Written when enqueued or merged, deleted in the same batch as its commit.
 * - `deckids/<boardId>`: the temporary id → server id map, so queued ops that name a temporary id
 *   still find their item after a restart.
 * - `comments/<boardId>/<cardId>`: the card's last comment listing and its unsent comment draft
 *   (`StoredComments`), so comments read before show offline and a draft survives a restart. Only
 *   a cache and a draft: one that can't be read is ignored (and written over by the next change).
 *
 * Writes go behind (`WriteBehind`): everything marked in one turn is one atomic batch. A queued op
 * or id map that can't be read blocks sending for the board (it is never guessed at or
 * overwritten); a store that can't be read at all also stops every write.
 */

export const boardKey = (boardId: number) => `board/${boardId}`;
export const opPrefix = (boardId: number) => `deckop/${boardId}/`;
export const opKey = (boardId: number, seq: number) => opPrefix(boardId) + String(seq).padStart(10, '0');
export const idsKey = (boardId: number) => `deckids/${boardId}`;
export const commentsPrefix = (boardId: number) => `comments/${boardId}/`;
export const commentsKey = (boardId: number, cardId: number) => commentsPrefix(boardId) + cardId;

/** A queued op as stored: `what` is its notice wording, e.g. `save "Title"`. */
export interface StoredOp {
  op: DeckOp;
  what: string;
}

export interface BoardCache {
  board: DeckBoard;
  stacks: DeckStack[];
}

export interface StoredIds {
  ids: [number, number][];
}

export const PERSIST_FAILED = "Changes couldn't be saved on this device.";
export const UNREADABLE = "Saved changes for this board couldn't be read.";

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const str = (v: unknown): v is string => typeof v === 'string';
const nums = (v: unknown) => Array.isArray(v) && v.every(num);
const card = (v: unknown) => isObject(v) && num(v.id) && num(v.stackId) && str(v.title) && Array.isArray(v.labels);
const named = (v: unknown) => isObject(v) && num(v.id);

/** The fields each op kind needs, checked before an op is restored (anything else is unreadable). */
const OP_FIELDS: { [K in DeckOpKind]: (op: Record<string, unknown>) => boolean } = {
  createCard: (o) => num(o.tempId) && num(o.stackId) && str(o.title) && isObject(o.fields),
  editCard: (o) => num(o.cardId) && card(o.base) && isObject(o.fields) &&
    (o.fields.labels === undefined || nums(o.fields.labels)) && (o.shownLabels === undefined || nums(o.shownLabels)),
  moveCard: (o) => num(o.cardId) && card(o.base) && num(o.stackId) && (num(o.index) || o.index === 'end') && str(o.at),
  archiveCard: (o) => num(o.cardId) && card(o.base),
  deleteCard: (o) => num(o.cardId) && card(o.base),
  createStack: (o) => num(o.tempId) && str(o.title),
  renameStack: (o) => num(o.stackId) && str(o.title),
  moveStack: (o) => num(o.stackId) && num(o.index),
  deleteStack: (o) => num(o.stackId) && named(o.base),
  createLabel: (o) => num(o.tempId) && str(o.title) && str(o.color),
  updateLabel: (o) => num(o.labelId) && isObject(o.patch),
  deleteLabel: (o) => num(o.labelId),
  updateBoard: (o) => named(o.base) && isObject(o.patch),
  archiveBoard: (o) => named(o.base),
  deleteBoard: (o) => named(o.base),
  createBoard: (o) => num(o.tempId) && str(o.title) && str(o.color),
  addComment: (o) => num(o.cardId) && str(o.message) && num(o.draftRev),
  editComment: (o) => num(o.cardId) && num(o.commentId) && str(o.base) && str(o.message),
  deleteComment: (o) => num(o.cardId) && num(o.commentId),
};

function isStoredOp(v: unknown): v is StoredOp {
  if (!isObject(v) || !str(v.what) || !isObject(v.op)) return false;
  const op = v.op;
  const fields = Object.hasOwn(OP_FIELDS, op.kind as string) ? OP_FIELDS[op.kind as DeckOpKind] : undefined;
  const hold = op.hold === undefined || (isObject(op.hold) && str(op.hold.conflict));
  const extra = hold && (op.refused === undefined || str(op.refused)) &&
    (op.sent === undefined || (isObject(op.sent) && str(op.sent.at) && nums(op.sent.known)));
  return !!fields && str(op.opId) && num(op.attempts) && extra && fields(op);
}

/** The op's ids can be read (`tempIds` walks every one of them). */
function usable(op: DeckOp): boolean {
  try {
    tempIds(op);
    return true;
  } catch {
    return false;
  }
}

function isIds(v: unknown): v is StoredIds {
  return isObject(v) && Array.isArray(v.ids) &&
    v.ids.every((e) => Array.isArray(e) && e.length === 2 && e.every((n) => typeof n === 'number'));
}

const comment = (v: unknown) => isObject(v) && num(v.id) && str(v.message) && str(v.authorDisplayName) && str(v.created);

function isComments(v: unknown): v is StoredComments {
  return isObject(v) && (v.listed === undefined || (Array.isArray(v.listed) && v.listed.every(comment))) &&
    (v.draft === undefined || (isObject(v.draft) && str(v.draft.text) && num(v.draft.revision)));
}

function isCache(v: unknown, boardId: number): v is BoardCache {
  return isObject(v) && isObject(v.board) && v.board.id === boardId && Array.isArray(v.board.labels) &&
    Array.isArray(v.stacks) && v.stacks.every((s) => isObject(s) && Array.isArray(s.cards));
}

/** What `restore` read. */
export interface Restored {
  board?: BoardCache;
  /** In queue order. */
  ops: StoredOp[];
  /** The id map entries the ops still need (only queued ops can name an old temporary id). */
  ids: [number, number][];
  /** Below every temporary id the records name: new ones start there. */
  tempFloor: number;
  /** Each card's comment record (by card id). */
  comments: [number, StoredComments][];
}

/** The controller's state the records are built from. */
export interface BoardRecordsHost {
  /** The queue now, oldest first. */
  queue(): readonly DeckOp[];
  what(opId: string): string;
  confirmed(): BoardState;
  ids(): ReadonlyMap<number, number>;
  /** The card's comment record now (undefined: it goes). */
  comments(cardId: number): StoredComments | undefined;
  /** `storage` changed. */
  changed(): void;
  /** A failed write went through: what waited for it can be sent. */
  recovered(): void;
  log(message: string): void;
}

const BOARD = 'board';
const IDS = 'ids';
const OP = 'op:';
const COMMENTS = 'comments:';

export class BoardRecords {
  private readonly writes: WriteBehind;
  /** Store keys of the ops stored or marked (by op id). */
  private readonly keys = new Map<string, string>();
  private seq = 0;
  private hydrated = false;
  /** Marked before `restore` finished: stored after it (their keys come after the stored ones). */
  private readonly early = new Set<string>();
  private persistError: string | undefined;
  /** Records that couldn't be read: counted as pending, never sent, never overwritten. */
  unreadable = 0;
  /** Sending is blocked (spec: a corrupt record blocks its owner). */
  blocked = false;
  private idsUnreadable = false;
  /** The records couldn't be read at all: nothing is written. */
  private off = false;

  constructor(
    private readonly store: SyncStore,
    private readonly boardId: number,
    private readonly host: BoardRecordsHost,
    timers?: Timers,
  ) {
    this.writes = new WriteBehind(store, {
      build: (tokens) => this.build(tokens),
      timers,
      onFailure: (err) => {
        if (err !== undefined) host.log(`persist failed: ${errorCategory(err)}`);
        const message = err === undefined ? undefined : PERSIST_FAILED;
        if (message !== this.persistError) {
          this.persistError = message;
          host.changed();
        }
        if (err === undefined) host.recovered();
      },
    });
  }

  /** The device store's trouble while it lasts. */
  get storage(): string | undefined {
    return this.blocked ? UNREADABLE : this.persistError;
  }

  markOp(opId: string) {
    this.mark(OP + opId);
  }

  markBoard() {
    this.mark(BOARD);
  }

  markIds() {
    this.mark(IDS);
  }

  markComments(cardId: number) {
    this.mark(COMMENTS + cardId);
  }

  private mark(token: string) {
    if (this.off) return;
    if (!this.hydrated) this.early.add(token);
    else this.writes.mark(token);
  }

  /**
   * Waits until everything marked is stored, one write attempt at a time: false when an attempt
   * failed (the caller sends nothing now; `recovered` says when to try again).
   */
  async stored(): Promise<boolean> {
    while (!this.writes.idle) if (!(await this.writes.settle())) return false;
    return true;
  }

  /** Resolves when everything marked so far is stored (waits through retries). */
  persisted(): Promise<void> {
    return this.writes.persisted();
  }

  dispose() {
    this.writes.dispose();
  }

  /** Reads the board's records once. Never rejects: what can't be read blocks sending. */
  async restore(): Promise<Restored> {
    const restored: Restored = { ops: [], ids: [], tempFloor: 0, comments: [] };
    const prefix = opPrefix(this.boardId);
    try {
      const corrupt: string[] = [];
      const rows = await this.store.scan<unknown>(prefix, { onCorrupt: (key) => corrupt.push(key) });
      let ids: unknown;
      try {
        ids = await this.store.get<unknown>(idsKey(this.boardId));
      } catch (err) {
        if (!(err instanceof CorruptRecordError)) throw err;
        this.idsUnreadable = true;
      }
      const cache = await this.store.get<unknown>(boardKey(this.boardId)).catch(() => undefined);
      restored.comments = await this.readComments();
      for (const key of [...corrupt, ...rows.map((r) => r.key)]) {
        const seq = Number(key.slice(prefix.length));
        if (Number.isFinite(seq)) this.seq = Math.max(this.seq, seq);
      }
      for (const { key, value } of rows) {
        if (!isStoredOp(value) || !usable(value.op)) {
          corrupt.push(key);
          continue;
        }
        this.keys.set(value.op.opId, key);
        restored.ops.push(value);
      }
      this.unreadable = corrupt.length;
      if (isIds(ids)) restored.ids = ids.ids;
      else if (ids !== undefined) this.idsUnreadable = true;
      if (isCache(cache, this.boardId)) restored.board = cache;
      else if (cache !== undefined) this.host.log('hydrate: board cache unreadable');
      if (this.unreadable || this.idsUnreadable) {
        this.blocked = true;
        this.host.log(`hydrate: ${this.unreadable + (this.idsUnreadable ? 1 : 0)} unreadable records`);
      }
      const named = new Set(restored.ops.flatMap((stored) => tempIds(stored.op)));
      const stored = restored.ids.length;
      // While something is unreadable, it may need any entry: the map stays whole.
      if (!this.blocked) restored.ids = restored.ids.filter(([temp]) => named.has(temp));
      if (restored.ids.length < stored) this.early.add(IDS);
      restored.tempFloor = Math.min(0, ...named, ...restored.ids.map(([temp]) => temp)) - 1;
    } catch (err) {
      this.blocked = true;
      this.off = true;
      this.early.clear();
      this.host.log(`hydrate failed: ${errorCategory(err)}`);
      return { ops: [], ids: [], tempFloor: 0, comments: [] };
    } finally {
      this.hydrated = true;
    }
    return restored;
  }

  /** The cards' comment records; one that can't be read is left out (it only held a cache and a draft). */
  private async readComments(): Promise<[number, StoredComments][]> {
    const prefix = commentsPrefix(this.boardId);
    const rows = await this.store.scan<unknown>(prefix, { onCorrupt: () => this.host.log('hydrate: a comment record is unreadable') });
    const out: [number, StoredComments][] = [];
    for (const { key, value } of rows) {
      const card = Number(key.slice(prefix.length));
      if (Number.isInteger(card) && isComments(value)) out.push([card, value]);
      else this.host.log('hydrate: a comment record is unreadable');
    }
    return out;
  }

  /** Restored ops that couldn't be used after all: they count as unreadable and block sending. */
  unusable(count: number) {
    this.unreadable += count;
    this.blocked = true;
    this.host.changed();
  }

  /** After the restored state was applied: what was marked meanwhile is stored now. */
  resume() {
    if (this.off) return;
    for (const op of this.host.queue()) if (this.early.has(OP + op.opId)) this.keyOf(op.opId);
    for (const token of this.early) this.writes.mark(token);
    this.early.clear();
  }

  private keyOf(opId: string): string {
    let key = this.keys.get(opId);
    if (!key) {
      key = opKey(this.boardId, ++this.seq);
      this.keys.set(opId, key);
    }
    return key;
  }

  private build(tokens: readonly string[]) {
    const puts: { key: string; value: unknown }[] = [];
    const deletes: string[] = [];
    const done: string[] = [];
    const queue = this.host.queue();
    for (const token of tokens) {
      if (token === BOARD) {
        const { board, stacks, removed } = this.host.confirmed();
        if (removed) deletes.push(boardKey(this.boardId));
        else puts.push({ key: boardKey(this.boardId), value: { board, stacks } satisfies BoardCache });
      } else if (token === IDS) {
        if (!this.idsUnreadable) puts.push({ key: idsKey(this.boardId), value: { ids: [...this.host.ids()] } satisfies StoredIds });
      } else if (token.startsWith(COMMENTS)) {
        const card = Number(token.slice(COMMENTS.length));
        const value = this.host.comments(card);
        if (value) puts.push({ key: commentsKey(this.boardId, card), value });
        else deletes.push(commentsKey(this.boardId, card));
      } else {
        const opId = token.slice(OP.length);
        const op = queue.find((o) => o.opId === opId);
        if (op) {
          puts.push({ key: this.keyOf(opId), value: { op, what: this.host.what(opId) } satisfies StoredOp });
        } else {
          const key = this.keys.get(opId);
          if (key) deletes.push(key);
          done.push(opId);
        }
      }
    }
    return { puts, deletes, written: () => { for (const id of done) this.keys.delete(id); } };
  }
}

/** The boards with stored ops (readable or not): their controllers are restored at start. */
export async function boardsWithOps(store: SyncStore): Promise<number[]> {
  const keys: string[] = [];
  const rows = await store.scan<unknown>('deckop/', { onCorrupt: (key) => keys.push(key) });
  keys.push(...rows.map((r) => r.key));
  const ids = new Set<number>();
  for (const key of keys) {
    const id = Number(key.split('/')[1]);
    if (Number.isInteger(id)) ids.add(id);
  }
  return [...ids];
}
