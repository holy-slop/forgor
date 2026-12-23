import { errorCategory, errorText } from '../errorText';
import { runInSession } from '../session';
import { HttpError } from '../errors';
import { normalizeColor } from './dates';
import { byOrder, endIndex, moveInList, nextOrder, reorderValues } from './order';
import type { CardRef, DeckApi, DeckBoard, DeckCard, DeckLabel, DeckStack } from './types';

/**
 * One Deck board: stacks, cards and labels. UI-agnostic: the screen subscribes with
 * useSyncExternalStore (same protocol as TaskListController); scripts drive it directly.
 *
 * State = the last confirmed server state + the queue of pending writes. Each write has an
 * optimistic effect (`apply`) that is replayed on top of the confirmed state, so the snapshot
 * shows every queued edit at once. Writes run in FIFO order. A write that
 * succeeds folds the server's answer into the confirmed state; a write that fails is dropped
 * (which rolls back exactly its effect), sets a notice, and the board is refetched once the queue
 * is empty. A refresh replaces the confirmed state; pending writes stay visible on top of it.
 *
 * New cards, stacks and labels get a negative temporary id until the server answers; every
 * method accepts the temporary id, also afterwards (`resolveId`). Writes that refer to an item
 * whose creation failed are dropped silently (the failed creation already showed a notice).
 *
 * Card edits go through `DeckApi.updateCard` (re-GET + full PUT) with the confirmed version as
 * `basedOn`; a card that changed on the server meanwhile is still written (on top of the latest
 * version) and a notice says so. Moves refetch the stacks afterwards, because Deck renumbers the
 * whole target stack and bumps the version of every card in it.
 */

export interface DescriptionDraft {
  original: string;
  markdown: string;
  plain: boolean;
}

export interface DeckBoardSnapshot {
  board: DeckBoard;
  removed?: boolean;
  /** Stacks in board order, each with its cards in order, including pending edits. */
  stacks: DeckStack[];
  loading: boolean;
  loadedOnce: boolean;
  /** Queued + in-flight writes. */
  pending: number;
  /** Last user-facing message (failed write, change made elsewhere); cleared by `clearNotice`. */
  notice?: string;
  /** Identifies this publication even when consecutive messages have the same text. */
  noticeId?: number;
  /** Offered in the next Add field if the edited card disappeared. */
  recoveredTitle?: string;
  /** Loading failed, or the board is gone. */
  error?: string;
}

export interface DeckBoardControllerOptions {
  /** When supplied, the signed-in presenter owns failure notices across navigation. */
  onWriteFailure?: (message: string) => void;
  onBoardCommit?: (board?: DeckBoard) => void;
  now?: () => Date;
  /** Called with a message for logs; never receives card contents or credentials. */
  log?: (message: string) => void;
}

export type CardEdit = Partial<Pick<DeckCard, 'title' | 'description' | 'duedate'>>;

export type CommentChange =
  | { kind: 'add'; message: string }
  | { kind: 'edit'; id: number; message: string }
  | { kind: 'delete'; id: number };

interface BoardState {
  board: DeckBoard;
  removed?: boolean;
  stacks: DeckStack[];
}

type Commit = (state: BoardState) => BoardState;

interface Op {
  onFailure?: () => void;
  writesCard?: number;
  labelChange?: { cardId: number; apply: (card: DeckCard, board: DeckBoard) => DeckCard };
  move?: { cardId: number; stackId: number };
  conflict?: boolean;
  base?: DeckCard;
  /** For the failure notice, e.g. `save "Title"`. */
  what: string;
  apply: (state: BoardState) => BoardState;
  /** Sends the write; resolves with how to fold the server's answer into the confirmed state. */
  run: (base?: DeckCard, conflict?: boolean) => Promise<Commit>;
}

/** The op refers to an item whose creation failed: drop it without a notice. */
class SkipOp extends Error {}

// -- pure state helpers ------------------------------------------------------------------------

function findCard(state: BoardState, id: number): DeckCard | undefined {
  for (const stack of state.stacks) {
    const card = stack.cards.find((c) => c.id === id);
    if (card) return card;
  }
  return undefined;
}

function differsFromReadback(base: DeckCard, saved: DeckCard): boolean {
  return base.title !== saved.title || base.description !== saved.description ||
    base.duedate !== saved.duedate || base.done !== saved.done ||
    base.stackId !== saved.stackId || base.order !== saved.order ||
    base.archived !== saved.archived || base.ownerUid !== saved.ownerUid ||
    base.commentsCount !== saved.commentsCount || base.labels.length !== saved.labels.length ||
    base.labels.some(label => !saved.labels.some(other => other.id === label.id));
}

function sortStacks(stacks: DeckStack[]): DeckStack[] {
  return [...stacks].sort(byOrder);
}

/** Board PUT returns current definitions. Preserve assignments only while their labels exist. */
function withBoard(state: BoardState, board: DeckBoard): BoardState {
  const definitions = new Map(board.labels.map(label => [label.id, label]));
  return {
    ...state,
    board,
    stacks: state.stacks.map(stack => ({
      ...stack,
      cards: stack.cards.map(card => {
        const changed = card.labels.some(label => {
          const fresh = definitions.get(label.id);
          return !fresh || fresh.title !== label.title || fresh.color !== label.color;
        });
        if (!changed) return card;
        return { ...card, labels: card.labels.flatMap(label => definitions.get(label.id) ?? []) };
      }),
    })),
  };
}

/** Replaces one card (same object for every other card); `null` removes it. */
function withCard(state: BoardState, id: number, fn: (card: DeckCard) => DeckCard | null): BoardState {
  const card = findCard(state, id);
  if (!card) return state;
  const next = fn(card);
  if (next === card) return state;
  return {
    ...state,
    stacks: state.stacks.map((s) => {
      if (!s.cards.includes(card)) return s;
      const cards = next ? s.cards.map((c) => (c === card ? next : c)) : s.cards.filter((c) => c !== card);
      return { ...s, cards: cards.sort(byOrder) };
    }),
  };
}

/** Puts the card into its stack (replacing a card with the same id anywhere). */
function placeCard(state: BoardState, card: DeckCard): BoardState {
  const removed = withCard(state, card.id, () => null);
  if (card.archived) return removed;
  return {
    ...removed,
    stacks: removed.stacks.map((s) => (s.id === card.stackId ? { ...s, cards: [...s.cards, card].sort(byOrder) } : s)),
  };
}

/**
 * Deck's reorder, predicted: the target stack is renumbered around the card, the source keeps its
 * gap. Moving into another stack that is a done column marks the card done (keeping an earlier time,
 * like `setDone`; `at` otherwise), moving out of one reopens it, as Deck does on the server.
 */
function moveCardState(
  state: BoardState,
  cardId: number,
  stackId: number,
  index: (cards: DeckCard[], cardId: number) => number,
  at: string,
): BoardState {
  const card = findCard(state, cardId);
  const target = state.stacks.find((s) => s.id === stackId);
  if (!card || !target) return state;
  const source = state.stacks.find((s) => s.id === card.stackId);
  let done = card.done;
  if (source !== target) {
    if (target.isDoneColumn) done = card.done ?? at;
    else if (source?.isDoneColumn) done = null;
  }
  const values = reorderValues(target.cards, cardId, index(target.cards, cardId));
  const renumber = (c: DeckCard) => {
    const order = values.get(c.id);
    return order === undefined || order === c.order ? c : { ...c, order };
  };
  return {
    ...state,
    stacks: state.stacks.map((s) => {
      if (s.id === stackId) {
        const cards = [...s.cards.filter((c) => c.id !== cardId), { ...card, stackId, done }];
        return { ...s, cards: cards.map(renumber).sort(byOrder) };
      }
      if (s.id === card.stackId) return { ...s, cards: s.cards.filter((c) => c.id !== cardId) };
      return s;
    }),
  };
}

function withoutUndefined<T extends object>(patch: T): Partial<T> {
  return Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) as Partial<T>;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// -- controller --------------------------------------------------------------------------------

export class DeckBoardController {
  // Keep the revision even for empty drafts and across composer remounts.
  private readonly commentDrafts = new Map<number, { text: string; sending: boolean; revision: number }>();

  private readonly draftListeners = new Set<(id: number) => void>();

  onCommentDraft(cardId: number, changed: () => void) {
    const listener = (id: number) => {
      if (this.resolveId(cardId) === id) changed();
    };
    this.draftListeners.add(listener);
    return () => { this.draftListeners.delete(listener); };
  }

  private readonly commentClears = new Set<(id: number, submitted: string) => void>();

  onCommentClear(cardId: number, clear: (submitted: string) => void) {
    const listener = (id: number, submitted: string) => {
      if (this.resolveId(cardId) === id) clear(submitted);
    };
    this.commentClears.add(listener);
    return () => { this.commentClears.delete(listener); };
  }

  commentDraft(id: number) {
    return this.commentDrafts.get(this.resolveId(id))?.text ?? '';
  }

  sendingComment(id: number) {
    return this.commentDrafts.get(this.resolveId(id))?.sending ?? false;
  }

  commentRevision(id: number) {
    return this.commentDrafts.get(this.resolveId(id))?.revision ?? 0;
  }

  setCommentDraft(id: number, text: string) {
    id = this.resolveId(id);
    this.commentDrafts.set(id, { text, sending: this.sendingComment(id), revision: this.commentRevision(id) + 1 });
    for (const listener of this.draftListeners) listener(id);
  }

  private confirmed: BoardState;
  private noticeSeq = 0;
  private snapshot: DeckBoardSnapshot;
  private readonly listeners = new Set<() => void>();
  private readonly queue: Op[] = [];
  private working: Promise<void> | null = null;
  private needsRefresh = false;
  /** Successful writes so far: a refresh that overlapped one is repeated. */
  private commits = 0;
  private generation = 0;
  private readonly idMap = new Map<number, number>();
  private nextTemp = -1;
  private readonly now: () => Date;

  constructor(
    private readonly api: DeckApi,
    board: DeckBoard,
    private readonly options: DeckBoardControllerOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.confirmed = { board, stacks: [] };
    this.snapshot = { board, stacks: [], loading: false, loadedOnce: false, pending: 0 };
  }

  get boardId(): number {
    return this.confirmed.board.id;
  }

  // -- store protocol (useSyncExternalStore) ---------------------------------------------------

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): DeckBoardSnapshot => this.snapshot;

  private publish(patch: Partial<DeckBoardSnapshot> = {}) {
    let view = this.confirmed;
    for (const op of this.queue) view = op.apply(view);
    if ('notice' in patch) patch.noticeId = patch.notice === undefined ? undefined : ++this.noticeSeq;
    this.snapshot = { ...this.snapshot, ...patch, board: view.board, removed: view.removed, stacks: view.stacks, pending: this.queue.length };
    for (const l of this.listeners) l();
  }

  private log(message: string) {
    this.options.log?.(message);
  }

  clearError() {
    this.publish({ error: undefined });
  }

  recoverTitle(title: string) {
    this.publish({
      recoveredTitle: title,
      notice: 'This card is no longer available. Tap Add to resume your title in a new card.',
    });
  }

  clearRecoveredTitle() {
    this.publish({ recoveredTitle: undefined });
  }

  clearNotice(id = this.snapshot.noticeId) {
    if (id === undefined || id !== this.snapshot.noticeId) return;
    this.publish({ notice: undefined });
  }

  /** The server id for a temporary id once it is known (otherwise the id itself). */
  resolveId(id: number): number {
    return id < 0 ? (this.idMap.get(id) ?? id) : id;
  }

  /** A card of the current snapshot (temporary ids accepted). */
  card(id: number): DeckCard | undefined {
    return findCard(this.snapshot, this.resolveId(id));
  }

  cardsOf(stackId: number): DeckCard[] {
    return this.snapshot.stacks.find((s) => s.id === this.resolveId(stackId))?.cards ?? [];
  }

  // -- loading ---------------------------------------------------------------------------------

  /** Fetches the board's stacks, cards and labels (pull to refresh). Pending writes stay on top. */
  async refresh(): Promise<void> {
    await this.readBoard();
  }

  /** Only a completed, current listing can confirm a missing card. */
  private async readBoard(): Promise<boolean> {
    if (this.confirmed.removed) return false;
    const generation = ++this.generation;
    this.publish({ loading: true });
    for (let attempt = 0; ; attempt++) {
      const commits = this.commits;
      let boards: DeckBoard[];
      let stacks: DeckStack[];
      try {
        [boards, stacks] = await runInSession(this.api.session, () =>
          Promise.all([this.api.listBoards(), this.api.listStacks(this.boardId)]));
      } catch (err) {
        if (generation !== this.generation) return false;
        this.publish({ loading: false, error: errorMessage(err) });
        throw err;
      }
      // A write finished meanwhile: this answer may predate it, so ask again.
      if (generation !== this.generation) return false;
      if (this.commits !== commits) {
        if (attempt < 3) continue;
        this.needsRefresh = true;
        this.kick();
        return false;
      }
      const board = boards.find((b) => b.id === this.boardId);
      this.confirmed = { board: board ?? this.confirmed.board, stacks: sortStacks(stacks) };
      this.publish({
        loading: false,
        loadedOnce: true,
        error: board ? undefined : 'This board was archived or deleted.',
      });
      this.log(`refresh: ${stacks.length} stacks`);
      return true;
    }
  }

  async flush(): Promise<void> {
    while (this.working) await this.working;
  }

  // -- worker ----------------------------------------------------------------------------------

  private enqueue(op: Op) {
    if (this.snapshot.removed) return;
    this.queue.push(op);
    this.publish();
    this.kick();
  }

  private kick() {
    if (this.working) return;
    // A follow-up refresh can synchronously publish and enqueue before its first await.
    // Install the worker promise before any of that code can run.
    this.working = Promise.resolve().then(() => this.work()).finally(() => {
      this.working = null;
      if (this.queue.length > 0 || this.needsRefresh) this.kick();
    });
  }

  private async work(): Promise<void> {
    let retried: Op | undefined;
    for (;;) {
      const op = this.queue[0];
      if (op) {
        const before = this.confirmed;
        let notice: string | undefined;
        try {
          const commit = await runInSession(this.api.session, () => op.run(op.base, op.conflict));
          this.confirmed = commit(this.confirmed);
          this.commits++;
          this.advanceQueuedBases(op);
        } catch (err) {
          if (op.base && op.writesCard !== undefined && err instanceof HttpError && err.status === 404) {
            const id = this.resolveId(op.writesCard);
            const refreshed = await this.readBoard().catch(() => false);
            if (refreshed && !findCard(this.confirmed, id)) {
              notice = 'The card was deleted on the server. Your change was not saved.';
            } else if (retried !== op) {
              retried = op;
              this.publish({ notice: 'Couldn’t reach the card. Retrying your changes.' });
              continue;
            } else {
              notice = `Couldn't ${op.what} — the server said not found.`;
            }
          } else if (!(err instanceof SkipOp)) {
            notice = `Couldn't ${op.what}. ${errorMessage(err)}`;
            this.needsRefresh = true;
            this.log(`write failed: ${errorMessage(err)}`);
          }
          op.onFailure?.();
        }
        this.queue.shift();
        if (this.confirmed.removed) {
          this.generation++;
          this.needsRefresh = false;
          this.options.onBoardCommit?.(undefined);
        } else if (before.board !== this.confirmed.board) {
          this.options.onBoardCommit?.(this.confirmed.board);
        }
        if (notice && this.options.onWriteFailure) {
          this.options.onWriteFailure(notice);
          notice = undefined;
        }
        this.publish(this.confirmed.removed ? { loading: false } : notice ? { notice } : {});
        continue;
      }
      if (this.needsRefresh) {
        this.needsRefresh = false;
        await this.refresh().catch(() => undefined);
        continue;
      }
      return;
    }
  }

  private advanceQueuedBases(op: Op) {
    // Only local writes to this card (including destination renumbering)
    // can advance a queued edit. A general refresh cannot.
    for (const pending of this.queue) {
      if (!pending.base) continue;
      const id = this.resolveId(pending.base.id);
      const saved = findCard(this.confirmed, id);
      if (!saved) continue;
      if (op.writesCard !== undefined && this.resolveId(op.writesCard) === id) {
        pending.base = saved;
        continue;
      }
      const base = pending.base;
      if (op.labelChange && this.resolveId(op.labelChange.cardId) === id) {
        pending.base = { ...op.labelChange.apply(base, this.confirmed.board) };
      } else if (op.move && this.resolveId(op.move.stackId) === saved.stackId) {
        pending.base = { ...base, stackId: saved.stackId, order: saved.order };
        // Deck changes completion only for the card crossing columns.
        if (this.resolveId(op.move.cardId) === id && base.stackId !== saved.stackId) {
          const stacks = this.confirmed.stacks;
          if (stacks.find(s => s.id === saved.stackId)?.isDoneColumn) {
            if (saved.done === null) pending.conflict = true;
            else pending.base.done = saved.done;
          } else if (stacks.find(s => s.id === base.stackId)?.isDoneColumn) {
            pending.base.done = null;
          }
        }
      } else {
        continue;
      }
      // Accept the local version bump, but remember unrelated changes even
      // if another readback arrives before this edit reaches the queue head.
      pending.conflict ||= differsFromReadback(pending.base, saved);
      pending.base.lastModified = saved.lastModified;
      pending.base.etag = saved.etag;
    }
  }

  /** At run time: the server id (the creation ran before), or skip if the creation failed. */
  private realId(id: number): number {
    const real = this.resolveId(id);
    if (real < 0) throw new SkipOp();
    return real;
  }

  private ref(cardId: number): CardRef {
    const id = this.realId(cardId);
    const card = findCard(this.confirmed, id);
    if (!card) throw new HttpError('The card no longer exists.', 404);
    return { boardId: this.boardId, stackId: card.stackId, cardId: id };
  }

  // Optimistic labels and moves may still be several operations away. Compare
  // readbacks against confirmed fields, falling back to the draft for a new card.
  private editBase(card: DeckCard): DeckCard {
    return findCard(this.confirmed, card.id) ?? card;
  }

  private changedElsewhere(title: string) {
    this.publish({ notice: `"${title}" was changed elsewhere too. Your change was saved on top of the latest version.` });
  }

  // -- cards -----------------------------------------------------------------------------------

  /** Adds a card at the bottom of the stack. Returns its temporary id. */
  createCard(stackId: number, title: string, fields: Pick<CardEdit, 'description' | 'duedate'> = {}): number {
    const temp = this.nextTemp--;
    const extra = withoutUndefined(fields);
    this.enqueue({
      writesCard: temp,
      what: `add "${title}"`,
      apply: (s) => {
        const sid = this.resolveId(stackId);
        const stack = s.stacks.find((x) => x.id === sid);
        if (!stack) return s;
        return placeCard(s, {
          id: temp, title, description: extra.description ?? '', stackId: sid, order: nextOrder(stack.cards),
          duedate: extra.duedate ?? null, done: null, archived: false, labels: [], commentsCount: 0, lastModified: 0,
          ownerUid: '',
        });
      },
      run: async () => {
        const sid = this.realId(stackId);
        const stack = this.confirmed.stacks.find((x) => x.id === sid);
        if (!stack) throw new Error('The column no longer exists.');
        const created = await this.api.createCard(this.boardId, sid, { title, order: nextOrder(stack.cards), ...extra });
        this.idMap.set(temp, created.id);
        const comment = this.commentDrafts.get(temp);
        if (comment) {
          this.commentDrafts.delete(temp);
          this.commentDrafts.set(created.id, comment);
        }
        const draft = this.drafts.get(temp);
        if (draft) {
          this.drafts.delete(temp);
          this.drafts.set(created.id, draft);
        }
        return (s) => placeCard(s, created);
      },
    });
    return temp;
  }

  // The signed-in account owns this controller, even after the card route closes.
  private drafts = new Map<number, DescriptionDraft & { pending: boolean }>();

  descriptionDraft(cardId: number) {
    return this.drafts.get(this.resolveId(cardId));
  }

  discardDescription(cardId: number) {
    if (this.descriptionDraft(cardId)?.pending) return;
    this.drafts.delete(this.resolveId(cardId));
    this.publish();
  }

  saveDescription(cardId: number, draft: DescriptionDraft) {
    if (this.descriptionDraft(cardId)?.pending) return;
    const pending = !!this.card(cardId) && !this.snapshot.removed;
    this.drafts.set(this.resolveId(cardId), { ...draft, pending });
    if (!pending) {
      this.publish({ notice: 'Couldn’t save description. Card unavailable.' });
      return;
    }
    this.queueEdit(cardId, { description: draft.markdown }, draft);
  }

  /** Title, description (Markdown) and due ("YYYY-MM-DD", a UTC instant, or null). */
  updateCard(cardId: number, patch: CardEdit): void {
    this.queueEdit(cardId, patch);
  }

  private queueEdit(cardId: number, patch: CardEdit, draft?: DescriptionDraft) {
    const card = this.card(cardId);
    const edit = withoutUndefined(patch);
    if (!card || Object.keys(edit).length === 0) return;
    this.enqueue({
      writesCard: cardId, base: this.editBase(card),
      what: `save "${edit.title ?? card.title}"`,
      apply: (s) => withCard(s, this.resolveId(cardId), (c) => ({ ...c, ...edit })),
      onFailure: () => {
        if (draft) this.drafts.set(this.resolveId(cardId), { ...draft, pending: false });
      },
      run: async (base, conflict) => {
        // A comment readback or queued write can advance the version while
        // the open editor still displays an earlier description.
        const version = draft && base ? { ...base, openedDescription: draft.original } : base;
        const { changedOnServer, ...saved } = await this.api.updateCard(this.ref(cardId), edit, version);
        if (draft) this.drafts.delete(this.resolveId(cardId));
        if (conflict || changedOnServer) this.changedElsewhere(saved.title);
        return (s) => placeCard(s, saved);
      },
    });
  }

  setDone(cardId: number, done: boolean): void {
    const card = this.card(cardId);
    if (!card) return;
    const at = this.now().toISOString();
    this.enqueue({
      writesCard: cardId, base: this.editBase(card),
      what: `${done ? 'complete' : 'reopen'} "${card.title}"`,
      apply: (s) => withCard(s, this.resolveId(cardId), (c) => ({ ...c, done: done ? (c.done ?? at) : null })),
      run: async (base, conflict) => {
        const ref = this.ref(cardId);
        const { changedOnServer, ...saved } = await this.api.setDone(ref, done, base);
        if (conflict || changedOnServer) this.changedElsewhere(saved.title);
        return (s) => placeCard(s, saved);
      },
    });
  }

  archiveCard(cardId: number): void {
    this.removeCard(cardId, 'archive', (ref) => this.api.setArchived(ref, true));
  }

  deleteCard(cardId: number): void {
    this.removeCard(cardId, 'delete', (ref) => this.api.deleteCard(ref));
  }

  private removeCard(cardId: number, verb: string, write: (ref: CardRef) => Promise<unknown>) {
    const card = this.card(cardId);
    if (!card) return;
    this.enqueue({
      what: `${verb} "${card.title}"`,
      apply: (s) => withCard(s, this.resolveId(cardId), () => null),
      run: async () => {
        const ref = this.ref(cardId);
        await write(ref);
        return (s) => withCard(s, ref.cardId, () => null);
      },
    });
  }

  /** Moves a card to final index `index` of a stack (its own stack to reorder). */
  moveCard(cardId: number, stackId: number, index: number): void {
    this.enqueueMove(cardId, stackId, () => Math.max(0, index));
  }

  moveCardToStackEnd(cardId: number, stackId: number): void {
    this.enqueueMove(cardId, stackId, endIndex);
  }

  private enqueueMove(cardId: number, stackId: number, index: (cards: DeckCard[], cardId: number) => number) {
    const card = this.card(cardId);
    if (!card) return;
    const at = this.now().toISOString();
    this.enqueue({
      move: { cardId, stackId },
      what: `move "${card.title}"`,
      apply: (s) => moveCardState(s, this.resolveId(cardId), this.resolveId(stackId), index, at),
      run: async () => {
        const ref = this.ref(cardId);
        const sid = this.realId(stackId);
        const target = this.confirmed.stacks.find((x) => x.id === sid);
        if (!target) throw new Error('The column no longer exists.');
        await this.api.moveCard(ref, { stackId: sid, order: index(target.cards, ref.cardId) });
        // Deck renumbered the target stack and bumped every card in it: take its answer.
        const stacks = await runInSession(this.api.session, () => this.api.listStacks(this.boardId));
        return (s) => ({ ...s, stacks: sortStacks(stacks) });
      },
    });
  }

  // -- stacks ----------------------------------------------------------------------------------

  /** Adds a stack at the end. Returns its temporary id. */
  createStack(title: string): number {
    const temp = this.nextTemp--;
    this.enqueue({
      what: `add the column "${title}"`,
      apply: (s) => ({
        ...s,
        stacks: sortStacks([...s.stacks, { id: temp, title, order: nextOrder(s.stacks), cards: [] }]),
      }),
      run: async () => {
        const created = await this.api.createStack(this.boardId, title, nextOrder(this.confirmed.stacks));
        this.idMap.set(temp, created.id);
        return (s) => ({ ...s, stacks: sortStacks([...s.stacks.filter((x) => x.id !== created.id), created]) });
      },
    });
    return temp;
  }

  /** Renames a stack to `title` trimmed; a name that only differs in surrounding spaces writes nothing. */
  renameStack(stackId: number, name: string): void {
    const stack = this.snapshot.stacks.find((s) => s.id === this.resolveId(stackId));
    const title = name.trim();
    if (!stack || stack.title.trim() === title) return;
    const rename = (s: BoardState, id: number) => ({
      ...s,
      stacks: s.stacks.map((x) => (x.id === id ? { ...x, title } : x)),
    });
    this.enqueue({
      what: `rename the column "${stack.title}"`,
      apply: (s) => rename(s, this.resolveId(stackId)),
      run: async () => {
        const id = this.realId(stackId);
        await this.api.updateStack(this.boardId, id, { title });
        return (s) => rename(s, id);
      },
    });
  }

  deleteStack(stackId: number): void {
    const stack = this.snapshot.stacks.find((s) => s.id === this.resolveId(stackId));
    if (!stack) return;
    const remove = (s: BoardState, id: number) => ({ ...s, stacks: s.stacks.filter((x) => x.id !== id) });
    this.enqueue({
      what: `delete the column "${stack.title}"`,
      apply: (s) => remove(s, this.resolveId(stackId)),
      run: async () => {
        const id = this.realId(stackId);
        await this.api.deleteStack(this.boardId, id);
        return (s) => remove(s, id);
      },
    });
  }

  /** Moves a stack to final index `toIndex`; only the stacks whose order changes are written. */
  moveStack(stackId: number, toIndex: number): void {
    const stack = this.snapshot.stacks.find((s) => s.id === this.resolveId(stackId));
    if (!stack) return;
    const reordered = (stacks: DeckStack[], id: number) =>
      moveInList(sortStacks(stacks), id, toIndex).map((x, i) => (x.order === i ? x : { ...x, order: i }));
    this.enqueue({
      what: `move the column "${stack.title}"`,
      apply: (s) => ({ ...s, stacks: reordered(s.stacks, this.resolveId(stackId)) }),
      run: async () => {
        const id = this.realId(stackId);
        const before = new Map(this.confirmed.stacks.map((x) => [x.id, x.order]));
        const changed = reordered(this.confirmed.stacks, id).filter((x) => before.get(x.id) !== x.order);
        for (const x of changed) await runInSession(this.api.session, () => this.api.updateStack(this.boardId, x.id, { order: x.order }));
        const orders = new Map(changed.map((x) => [x.id, x.order]));
        return (s) => ({
          ...s,
          stacks: sortStacks(s.stacks.map((x) => (orders.has(x.id) ? { ...x, order: orders.get(x.id)! } : x))),
        });
      },
    });
  }

  /** Renames and/or recolours the board. Only the fields given are sent and shown changed. */
  updateBoard(edit: { title?: string; color?: string }) {
    const patch = {
      ...(edit.title !== undefined ? { title: edit.title } : {}),
      ...(edit.color !== undefined ? { color: normalizeColor(edit.color) } : {}),
    };
    if (!Object.keys(patch).length) return;
    this.enqueue({
      what: 'update the board',
      apply: s => ({ ...s, board: { ...s.board, ...patch } }),
      run: async () => {
        const board = await this.api.updateBoard(this.boardId, patch);
        return s => withBoard(s, board);
      },
    });
  }

  archiveBoard() {
    this.removeBoard(true);
  }

  deleteBoard() {
    this.removeBoard(false);
  }

  private removeBoard(archive: boolean) {
    const remove: Commit = s => ({
      ...s, removed: true, board: archive ? { ...s.board, archived: true } : s.board,
    });
    this.enqueue({
      what: archive ? 'archive the board' : 'delete the board',
      apply: remove,
      run: async () => {
        if (archive) await this.api.updateBoard(this.boardId, { archived: true });
        else await this.api.deleteBoard(this.boardId);
        return remove;
      },
    });
  }

  // The baseline excludes older identical posts, including ones in the same second.
  private async postComment(ref: CardRef, message: string) {
    const comments = await this.api.listComments(ref);
    const before = new Set(comments.map(c => c.id));
    try {
      await this.api.createComment(ref, message);
    } catch (error) {
      const category = errorCategory(error);
      if (category === 'auth') throw error;
      const warning = `This comment may already be posted. ${errorText(error)}`;
      if (category === 'offline') {
        // Only verification can resume after an ambiguous POST. Even an empty
        // read can race a late commit, so it cannot rule out a duplicate.
        const after = await runInSession(this.api.session, () => this.api.listComments(ref)).catch(() => []);
        if (after.some(c => c.isOwn === true && c.message === message && !before.has(c.id))) {
          throw new Error(`${warning} A matching comment appeared.`);
        }
      }
      throw new Error(warning);
    }
  }

  async listComments(cardId: number) {
    await this.flush();
    return runInSession(this.api.session, () => this.api.listComments(this.ref(cardId)));
  }

  async writeComment(cardId: number, change: CommentChange): Promise<boolean> {
    if (change.kind !== 'add') return this.queueComment(cardId, change);
    if (this.sendingComment(cardId)) return false;

    const submitted = { text: this.commentDraft(cardId), sending: true, revision: this.commentRevision(cardId) };
    this.commentDrafts.set(this.resolveId(cardId), submitted);
    let confirmed = false;
    try {
      confirmed = await this.queueComment(cardId, change);
      return confirmed;
    } finally {
      const id = this.resolveId(cardId);
      const current = this.commentDrafts.get(id)!;
      current.sending = false;
      if (confirmed && current.revision === submitted.revision) {
        const sent = current.text;
        current.text = '';
        for (const listener of this.draftListeners) listener(id);
        for (const clear of this.commentClears) clear(id, sent);
      }
      this.publish();
    }
  }

  private async queueComment(cardId: number, change: CommentChange): Promise<boolean> {
    let saved = false;
    this.enqueue({
      what: change.kind + ' a comment',
      apply: state => state,
      run: async () => {
        const ref = this.ref(cardId);
        switch (change.kind) {
          case 'add': await this.postComment(ref, change.message); break;
          case 'edit': await this.api.updateComment(ref, change.id, change.message); break;
          case 'delete': await this.api.deleteComment(ref, change.id); break;
        }
        saved = true;
        // A failed readback must never invite a duplicate POST.
        try {
          const fresh = await runInSession(this.api.session, () => this.api.getCard(ref));
          return state => placeCard(state, fresh);
        } catch {
          this.needsRefresh = true;
          return state => state;
        }
      },
    });
    await this.flush();
    return saved;
  }

  // -- labels (the UI calls them tags; notices say "tag") --------------------------------------

  /** Adds a board label. Returns its temporary id, or undefined (with a notice) when refused. */
  createLabel(title: string, color: string): number | undefined {
    if (this.snapshot.board.labels.some((l) => l.title === title)) {
      this.publish({ notice: `A tag named "${title}" already exists.` });
      return undefined;
    }
    let hex: string;
    try {
      hex = normalizeColor(color);
    } catch (err) {
      this.publish({ notice: errorMessage(err) });
      return undefined;
    }
    const temp = this.nextTemp--;
    this.enqueue({
      what: `add the tag "${title}"`,
      apply: (s) => ({ ...s, board: { ...s.board, labels: [...s.board.labels, { id: temp, title, color: hex }] } }),
      run: async () => {
        const label = await this.api.createLabel(this.boardId, { title, color: hex });
        this.idMap.set(temp, label.id);
        return (s) => ({
          ...s,
          board: { ...s.board, labels: [...s.board.labels.filter((l) => l.id !== label.id), label] },
        });
      },
    });
    return temp;
  }

  /** Renames and/or recolours a label. Only the fields given are sent and shown changed. */
  updateLabel(id: number, edit: { title?: string; color?: string }) {
    const { title, color } = edit;
    if (title !== undefined && this.snapshot.board.labels.some(l => l.id !== this.resolveId(id) && l.title === title)) {
      this.publish({ notice: `A tag named "${title}" already exists.` });
      return;
    }
    const patch = {
      ...(title !== undefined ? { title } : {}),
      ...(color !== undefined ? { color: normalizeColor(color) } : {}),
    };
    if (!Object.keys(patch).length) return;
    this.changeLabel(id, patch);
  }

  deleteLabel(id: number) {
    this.changeLabel(id);
  }

  private changeLabel(id: number, edit?: Partial<Omit<DeckLabel, 'id'>>) {
    const change = (state: BoardState, value = edit): BoardState => {
      const real = this.resolveId(id);
      const replace = (labels: DeckLabel[]) => value
        ? labels.map(l => l.id === real ? { ...l, ...value, id: real } : l)
        : labels.filter(l => l.id !== real);
      return {
        ...state,
        board: { ...state.board, labels: replace(state.board.labels) },
        stacks: state.stacks.map(stack => ({
          ...stack,
          cards: stack.cards.map(card => card.labels.some(l => l.id === real)
            ? { ...card, labels: replace(card.labels) } : card),
        })),
      };
    };
    this.enqueue({
      what: edit ? 'update the tag' : 'delete the tag',
      apply: change,
      run: async () => {
        const real = this.realId(id);
        if (!edit) {
          await this.api.deleteLabel(this.boardId, real);
          return change;
        }
        const label = await this.api.updateLabel(this.boardId, real, edit);
        return s => change(s, label);
      },
    });
  }

  /** Assigns a board label to a card, unless the card already has it. */
  assignLabel(cardId: number, labelId: number): void {
    const card = this.card(cardId);
    if (!card || card.labels.some((l) => l.id === this.resolveId(labelId))) return;
    this.enqueueLabel(card, cardId, labelId, true);
  }

  unassignLabel(cardId: number, labelId: number): void {
    const card = this.card(cardId);
    if (!card || !card.labels.some((l) => l.id === this.resolveId(labelId))) return;
    this.enqueueLabel(card, cardId, labelId, false);
  }

  private enqueueLabel(card: DeckCard, cardId: number, labelId: number, assign: boolean) {
    const applyLabel = (c: DeckCard, board: DeckBoard) => {
      const lid = this.resolveId(labelId);
      const label = board.labels.find((l) => l.id === lid);
      const has = c.labels.some((l) => l.id === lid);
      if (assign) return has || !label ? c : { ...c, labels: [...c.labels, label] };
      return has ? { ...c, labels: c.labels.filter((l) => l.id !== lid) } : c;
    };
    this.enqueue({
      labelChange: { cardId, apply: applyLabel },
      what: `change the tags of "${card.title}"`,
      apply: (s) => withCard(s, this.resolveId(cardId), (c) => applyLabel(c, s.board)),
      run: async () => {
        const ref = this.ref(cardId);
        const lid = this.realId(labelId);
        await (assign ? this.api.assignLabel(ref, lid) : this.api.removeLabel(ref, lid));
        // Label changes bump the card's version: read it back so later edits are not flagged.
        const fresh = await runInSession(this.api.session, () => this.api.getCard(ref));
        return (s) => placeCard(s, fresh);
      },
    });
  }
}
