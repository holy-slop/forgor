import { runInSession } from '../session';
import { HttpError } from '../errors';
import { normalizeColor } from './dates';
import { cardRef, runOp, SkipOp, type ExecContext } from './executor';
import { nextOrder } from './order';
import { labelDelta, resolveOp, withOpId, type DeckOp, type NewDeckOp } from './ops';
import { applyLabelDelta, applyOp, findCard, sortStacks, type BoardState } from './transforms';
import type { DeckApi, DeckBoard, DeckCard, DeckStack } from './types';

/**
 * One Deck board: stacks, cards and labels. UI-agnostic: the screen subscribes with
 * useSyncExternalStore (same protocol as TaskListController); scripts drive it directly.
 *
 * State = the last confirmed server state + the queue of pending writes, each a plain `DeckOp`
 * (ops.ts). Each op's optimistic effect (`applyOp`, transforms.ts) is replayed on top of the
 * confirmed state, so the snapshot shows every queued edit at once. Writes run in FIFO order
 * (executor.ts sends each). A write that succeeds folds the server's answer into the confirmed state; a write that fails is dropped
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
  /** `base`: the message the edit started from. */
  | { kind: 'edit'; id: number; message: string; base?: string }
  | { kind: 'delete'; id: number };

interface OpMeta {
  /** For the failure notice, e.g. `save "Title"`. */
  what: string;
  /** The card write landed (before its notice). */
  onSaved?: () => void;
  /** The op ran without an error. */
  onSuccess?: () => void;
  onFailure?: () => void;
}

/** An edit sent with its base as the version; earlier local writes advance that base. */
type VersionedEdit = Extract<DeckOp, { kind: 'editCard' }>;

function isVersioned(op: DeckOp): op is VersionedEdit {
  return op.kind === 'editCard' && op.fields.labels === undefined;
}

/** The card whose confirmed version this op's answer replaces. */
function writtenCard(op: DeckOp): number | undefined {
  if (op.kind === 'createCard') return op.tempId;
  return isVersioned(op) ? op.cardId : undefined;
}

function differsFromReadback(base: DeckCard, saved: DeckCard): boolean {
  return base.title !== saved.title || base.description !== saved.description ||
    base.duedate !== saved.duedate || base.done !== saved.done ||
    base.stackId !== saved.stackId || base.order !== saved.order ||
    base.archived !== saved.archived || base.ownerUid !== saved.ownerUid ||
    base.commentsCount !== saved.commentsCount || base.labels.length !== saved.labels.length ||
    base.labels.some(label => !saved.labels.some(other => other.id === label.id));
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
  /** Pending writes as plain data, oldest first; the head is in flight. */
  private readonly queue: DeckOp[] = [];
  /** In-memory extras per op id: the notice wording and draft callbacks. */
  private readonly meta = new Map<string, OpMeta>();
  /** Queued edits whose base was advanced over a change made elsewhere. */
  private readonly conflicts = new Set<string>();
  private opSeq = 0;
  private readonly opPrefix = Math.random().toString(36).slice(2, 8);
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
    for (const op of this.queue) view = applyOp(view, resolveOp(op, (id) => this.resolveId(id)));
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

  private enqueue(body: NewDeckOp, meta: OpMeta) {
    if (this.snapshot.removed) return;
    const op = withOpId(body, `${this.opPrefix}-${++this.opSeq}`);
    this.queue.push(op);
    this.meta.set(op.opId, meta);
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

  private readonly ctx: ExecContext = {
    resolveId: (id) => this.resolveId(id),
    confirmed: () => this.confirmed,
    now: () => this.now(),
    created: (tempId, id) => this.created(tempId, id),
    cardSaved: (op, card) => {
      this.meta.get(op.opId)?.onSaved?.();
      if (this.conflicts.has(op.opId) || card.changedOnServer) this.changedElsewhere(card.title);
    },
    refreshLater: () => { this.needsRefresh = true; },
  };

  private async work(): Promise<void> {
    for (;;) {
      const op = this.queue[0];
      if (op) {
        const meta = this.meta.get(op.opId);
        const before = this.confirmed;
        let notice: string | undefined;
        try {
          const commit = await runInSession(this.api.session, () => runOp(this.api, op, this.ctx));
          meta?.onSuccess?.();
          this.confirmed = commit(this.confirmed);
          this.commits++;
          this.advanceQueuedBases(op);
        } catch (err) {
          if (isVersioned(op) && err instanceof HttpError && err.status === 404) {
            const id = this.resolveId(op.cardId);
            const refreshed = await this.readBoard().catch(() => false);
            if (refreshed && !findCard(this.confirmed, id)) {
              notice = 'The card was deleted on the server. Your change was not saved.';
            } else if (op.attempts === 0) {
              this.queue[0] = { ...op, attempts: op.attempts + 1 };
              this.publish({ notice: 'Couldn’t reach the card. Retrying your changes.' });
              continue;
            } else {
              notice = `Couldn't ${meta?.what} — the server said not found.`;
            }
          } else if (!(err instanceof SkipOp)) {
            notice = `Couldn't ${meta?.what}. ${errorMessage(err)}`;
            this.needsRefresh = true;
            this.log(`write failed: ${errorMessage(err)}`);
          }
          meta?.onFailure?.();
        }
        this.queue.shift();
        this.meta.delete(op.opId);
        this.conflicts.delete(op.opId);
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

  /** A creation answered: later calls and drafts use the server id. */
  private created(tempId: number, id: number) {
    this.idMap.set(tempId, id);
    const comment = this.commentDrafts.get(tempId);
    if (comment) {
      this.commentDrafts.delete(tempId);
      this.commentDrafts.set(id, comment);
    }
    const draft = this.drafts.get(tempId);
    if (draft) {
      this.drafts.delete(tempId);
      this.drafts.set(id, draft);
    }
  }

  private advanceQueuedBases(op: DeckOp) {
    // Only local writes to this card (including destination renumbering)
    // can advance a queued edit. A general refresh cannot.
    const written = writtenCard(op);
    for (const [i, pending] of this.queue.entries()) {
      if (!isVersioned(pending)) continue;
      const id = this.resolveId(pending.base.id);
      const saved = findCard(this.confirmed, id);
      if (!saved) continue;
      if (written !== undefined && this.resolveId(written) === id) {
        this.queue[i] = { ...pending, base: saved };
        continue;
      }
      let base = pending.base;
      if (op.kind === 'editCard' && op.fields.labels && this.resolveId(op.cardId) === id) {
        const resolved = resolveOp(op, (x) => this.resolveId(x)) as VersionedEdit;
        base = applyLabelDelta(base, labelDelta(resolved), this.confirmed.board);
      } else if (op.kind === 'moveCard' && this.resolveId(op.stackId) === saved.stackId) {
        base = { ...base, stackId: saved.stackId, order: saved.order };
        // Deck changes completion only for the card crossing columns.
        if (this.resolveId(op.cardId) === id && pending.base.stackId !== saved.stackId) {
          const stacks = this.confirmed.stacks;
          if (stacks.find(s => s.id === saved.stackId)?.isDoneColumn) {
            if (saved.done === null) this.conflicts.add(pending.opId);
            else base.done = saved.done;
          } else if (stacks.find(s => s.id === pending.base.stackId)?.isDoneColumn) {
            base.done = null;
          }
        }
      } else {
        continue;
      }
      // Accept the local version bump, but remember unrelated changes even
      // if another readback arrives before this edit reaches the queue head.
      if (differsFromReadback(base, saved)) this.conflicts.add(pending.opId);
      this.queue[i] = { ...pending, base: { ...base, lastModified: saved.lastModified, etag: saved.etag } };
    }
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
    const tempId = this.nextTemp--;
    const stack = this.snapshot.stacks.find((x) => x.id === this.resolveId(stackId));
    this.enqueue({
      kind: 'createCard', tempId, stackId: this.resolveId(stackId), title,
      order: stack ? nextOrder(stack.cards) : 0, fields: withoutUndefined(fields),
    }, { what: `add "${title}"` });
    return tempId;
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
    const fields = withoutUndefined(patch);
    if (!card || Object.keys(fields).length === 0) return;
    this.enqueue({
      kind: 'editCard', cardId: this.resolveId(cardId), base: this.editBase(card), fields,
      // A comment readback or queued write can advance the version while
      // the open editor still displays an earlier description.
      ...(draft ? { openedDescription: draft.original } : {}),
    }, {
      what: `save "${fields.title ?? card.title}"`,
      onSaved: () => {
        if (draft) this.drafts.delete(this.resolveId(cardId));
      },
      onFailure: () => {
        if (draft) this.drafts.set(this.resolveId(cardId), { ...draft, pending: false });
      },
    });
  }

  setDone(cardId: number, done: boolean): void {
    const card = this.card(cardId);
    if (!card) return;
    this.enqueue({
      kind: 'editCard', cardId: this.resolveId(cardId), base: this.editBase(card),
      fields: { done: done ? this.now().toISOString() : null },
    }, { what: `${done ? 'complete' : 'reopen'} "${card.title}"` });
  }

  archiveCard(cardId: number): void {
    this.removeCard(cardId, 'archiveCard', 'archive');
  }

  deleteCard(cardId: number): void {
    this.removeCard(cardId, 'deleteCard', 'delete');
  }

  private removeCard(cardId: number, kind: 'archiveCard' | 'deleteCard', verb: string) {
    const card = this.card(cardId);
    if (!card) return;
    this.enqueue({ kind, cardId: this.resolveId(cardId), base: card }, { what: `${verb} "${card.title}"` });
  }

  /** Moves a card to final index `index` of a stack (its own stack to reorder). */
  moveCard(cardId: number, stackId: number, index: number): void {
    this.enqueueMove(cardId, stackId, Math.max(0, index));
  }

  moveCardToStackEnd(cardId: number, stackId: number): void {
    this.enqueueMove(cardId, stackId, 'end');
  }

  private enqueueMove(cardId: number, stackId: number, index: number | 'end') {
    const card = this.card(cardId);
    if (!card) return;
    this.enqueue({
      kind: 'moveCard', cardId: this.resolveId(cardId), base: card, stackId: this.resolveId(stackId), index,
      at: this.now().toISOString(),
    }, { what: `move "${card.title}"` });
  }

  // -- stacks ----------------------------------------------------------------------------------

  /** Adds a stack at the end. Returns its temporary id. */
  createStack(title: string): number {
    const tempId = this.nextTemp--;
    this.enqueue(
      { kind: 'createStack', tempId, title, order: nextOrder(this.snapshot.stacks) },
      { what: `add the column "${title}"` },
    );
    return tempId;
  }

  /** Renames a stack to `title` trimmed; a name that only differs in surrounding spaces writes nothing. */
  renameStack(stackId: number, name: string): void {
    const stack = this.snapshot.stacks.find((s) => s.id === this.resolveId(stackId));
    const title = name.trim();
    if (!stack || stack.title.trim() === title) return;
    this.enqueue(
      { kind: 'renameStack', stackId: stack.id, base: stack.title, title },
      { what: `rename the column "${stack.title}"` },
    );
  }

  deleteStack(stackId: number): void {
    const stack = this.snapshot.stacks.find((s) => s.id === this.resolveId(stackId));
    if (!stack) return;
    this.enqueue({ kind: 'deleteStack', stackId: stack.id, base: stack }, { what: `delete the column "${stack.title}"` });
  }

  /** Moves a stack to final index `toIndex`; only the stacks whose order changes are written. */
  moveStack(stackId: number, toIndex: number): void {
    const stack = this.snapshot.stacks.find((s) => s.id === this.resolveId(stackId));
    if (!stack) return;
    this.enqueue({ kind: 'moveStack', stackId: stack.id, index: toIndex }, { what: `move the column "${stack.title}"` });
  }

  /** Renames and/or recolours the board. Only the fields given are sent and shown changed. */
  updateBoard(edit: { title?: string; color?: string }) {
    const patch = {
      ...(edit.title !== undefined ? { title: edit.title } : {}),
      ...(edit.color !== undefined ? { color: normalizeColor(edit.color) } : {}),
    };
    if (!Object.keys(patch).length) return;
    this.enqueue({ kind: 'updateBoard', base: this.snapshot.board, patch }, { what: 'update the board' });
  }

  archiveBoard() {
    this.enqueue({ kind: 'archiveBoard', base: this.snapshot.board }, { what: 'archive the board' });
  }

  deleteBoard() {
    this.enqueue({ kind: 'deleteBoard', base: this.snapshot.board }, { what: 'delete the board' });
  }

  // -- comments --------------------------------------------------------------------------------

  async listComments(cardId: number) {
    await this.flush();
    return runInSession(this.api.session, () => this.api.listComments(cardRef(this.ctx, cardId)));
  }

  async writeComment(cardId: number, change: CommentChange): Promise<boolean> {
    if (change.kind !== 'add') return this.queueComment(cardId, change);
    if (this.sendingComment(cardId)) return false;

    const submitted = { text: this.commentDraft(cardId), sending: true, revision: this.commentRevision(cardId) };
    this.commentDrafts.set(this.resolveId(cardId), submitted);
    let confirmed = false;
    try {
      confirmed = await this.queueComment(cardId, change, submitted.revision);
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

  private async queueComment(cardId: number, change: CommentChange, draftRev = 0): Promise<boolean> {
    let saved = false;
    const id = this.resolveId(cardId);
    const body: NewDeckOp = change.kind === 'add'
      ? { kind: 'addComment', cardId: id, message: change.message, draftRev }
      : change.kind === 'edit'
        ? { kind: 'editComment', cardId: id, commentId: change.id, base: change.base ?? '', message: change.message }
        : { kind: 'deleteComment', cardId: id, commentId: change.id };
    this.enqueue(body, { what: change.kind + ' a comment', onSuccess: () => { saved = true; } });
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
    const tempId = this.nextTemp--;
    this.enqueue({ kind: 'createLabel', tempId, title, color: hex }, { what: `add the tag "${title}"` });
    return tempId;
  }

  /** Renames and/or recolours a label. Only the fields given are sent and shown changed. */
  updateLabel(id: number, edit: { title?: string; color?: string }) {
    const { title, color } = edit;
    const labelId = this.resolveId(id);
    if (title !== undefined && this.snapshot.board.labels.some(l => l.id !== labelId && l.title === title)) {
      this.publish({ notice: `A tag named "${title}" already exists.` });
      return;
    }
    const patch = {
      ...(title !== undefined ? { title } : {}),
      ...(color !== undefined ? { color: normalizeColor(color) } : {}),
    };
    if (!Object.keys(patch).length) return;
    const base = this.snapshot.board.labels.find((l) => l.id === labelId) ?? null;
    this.enqueue({ kind: 'updateLabel', labelId, base, patch }, { what: 'update the tag' });
  }

  deleteLabel(id: number) {
    this.enqueue({ kind: 'deleteLabel', labelId: this.resolveId(id) }, { what: 'delete the tag' });
  }

  /** Assigns a board label to a card, unless the card already has it. */
  assignLabel(cardId: number, labelId: number): void {
    const card = this.card(cardId);
    const id = this.resolveId(labelId);
    if (!card || card.labels.some((l) => l.id === id)) return;
    this.enqueueLabels(card, [...card.labels.map((l) => l.id), id]);
  }

  unassignLabel(cardId: number, labelId: number): void {
    const card = this.card(cardId);
    const id = this.resolveId(labelId);
    if (!card || !card.labels.some((l) => l.id === id)) return;
    this.enqueueLabels(card, card.labels.map((l) => l.id).filter((x) => x !== id));
  }

  /** The card's whole label set, relative to the card as shown (its base). */
  private enqueueLabels(card: DeckCard, labels: number[]) {
    this.enqueue(
      { kind: 'editCard', cardId: card.id, base: card, fields: { labels } },
      { what: `change the tags of "${card.title}"` },
    );
  }
}
