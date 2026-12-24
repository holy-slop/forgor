import { runInSession } from '../session';
import type { Conflict, Resolution } from '../sync/conflicts';
import { BoardCore } from './boardCore';
import { movedConflict, movedOp, type RecordBatch } from './boardRecords';
import { BoardSync } from './boardSync';
import type {
  CardEdit, CommentChange, DeckBoardControllerOptions, DeckBoardSnapshot, DescriptionDraft,
} from './boardTypes';
import type { CommentView } from './comments';
import { planResolution, RIGHTS_LOST } from './conflicts';
import { normalizeColor } from './dates';
import { cardOf, lacksRights } from './holds';
import { nextOrder } from './order';
import { describe, userMessage, type OpMeta } from './opQueue';
import { isComment, type DeckOp, type NewDeckOp } from './ops';
import { findCard, type BoardState } from './transforms';
import type { DeckApi, DeckBoard, DeckCard, DeckComment } from './types';

export { MAX_ATTEMPTS } from './opQueue';
export type {
  CardEdit, CommentChange, DeckBoardControllerOptions, DeckBoardSnapshot, DescriptionDraft, RefusedOp,
} from './boardTypes';

function withoutUndefined<T extends object>(patch: T): Partial<T> {
  return Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/**
 * One Deck board: stacks, cards and labels. UI-agnostic: the screen subscribes with
 * useSyncExternalStore (same protocol as TaskListController); scripts drive it directly.
 *
 * State = the last confirmed server state + the queue of pending writes, each a plain `DeckOp`
 * (ops.ts). Each op's optimistic effect (`applyOp`, transforms.ts) is replayed on top of the
 * confirmed state, so the snapshot shows every queued edit at once. Writes run in FIFO order
 * (executor.ts sends each, merging with the cloud first). An edit of a card whose last queued op is
 * an edit not yet running merges into it (`coalesceEdits`). A write that succeeds folds the server's
 * answer into the confirmed state. A refresh replaces the confirmed state; pending writes stay
 * visible on top of it.
 *
 * Failures (decision 10, docs/conflicts.md): a write that can't reach the server stays queued (no
 * notice): the worker stops and reads the board before its next send (`flush`, a refresh or a new
 * edit starts it again). Other transient failures (5xx, 429, timeouts) count an attempt and wait
 * the same way; the fifth, and every permanent refusal (4xx, Deck's readable 500s such as "This
 * board is archived."), leaves the op `refused`: shown, not sent, until `retryOp` or `discardOp`
 * (which rolls it back).
 *
 * Conflicts (docs/architecture.md, "Conflicts"; decision 12 in docs/conflicts.md): an op the
 * executor can't merge is held on a conflict recorded in the `ConflictCenter` (owner `{ kind:
 * 'board', id }`) before the hold is stored. Held ops stay editable and hold what depends on them
 * (holds.ts); the rest runs. The center's resolution changes the queue as an ordinary local change
 * (conflicts.ts). Without a center a conflict refuses the op instead.
 *
 * Comments (comments.ts) go through the same queue: adds, edits and deletes show at once on top of
 * the card's last listing (`commentView`) and are sent in turn. A POST whose delivery is uncertain
 * is refused with a warning, never sent again by itself (executor.ts `UncertainPost`); an add is
 * stamped (`sent`) before its POST, so one a restart cut short is refused too.
 *
 * Persistence (with `records`, boardRecords.ts): the queue (holds and refusals included), the
 * temporary id map, the confirmed state and each card's comment listing and draft are stored, and
 * `hydrate()` restores them, so the board shows offline and its queue survives a restart. An op is
 * stored before it may be sent, and deleted with its commit. `releaseOrphanHolds` ends holds whose
 * conflict is missing.
 *
 * New cards, stacks and labels get a negative temporary id until the server answers; every
 * method accepts the temporary id, also afterwards (`resolveId`). So does a board created here
 * (boardList.ts): until it exists on the server nothing is read or sent, and once its create ran
 * the controller moves to the server id (`boardCreated`). A create that may have reached the
 * server is adopted rather than sent twice (executor.ts; decision 8 in docs/conflicts.md). Moves
 * refetch the stacks afterwards, because Deck renumbers the whole target stack and bumps the
 * version of every card in it.
 *
 * Parts (this class wires them and keeps the public API): boardCore.ts (the shared state and the
 * snapshot), boardSync.ts (restore, reads and the write worker), descriptionDrafts.ts and
 * tagLog.ts.
 */
export class DeckBoardController {
  private readonly core: BoardCore;
  private readonly sync: BoardSync;

  constructor(
    private readonly api: DeckApi,
    board: DeckBoard,
    private readonly options: DeckBoardControllerOptions = {},
  ) {
    this.core = new BoardCore(board, options, {
      recovered: () => this.sync.recovered(),
      resolve: (conflict, resolution) => this.resolveConflict(conflict, resolution),
    });
    this.sync = new BoardSync(this.core, api, options);
  }

  get boardId(): number {
    return this.core.boardId;
  }

  // -- store protocol (useSyncExternalStore) ---------------------------------------------------

  subscribe = (listener: () => void): (() => void) => this.core.subscribe(listener);

  getSnapshot = (): DeckBoardSnapshot => this.core.snapshot;

  /**
   * `listed` (this board as listed after `commitMark()` gave `since`) with the tag changes committed
   * here since then and the queued ones on top: what a plan over the whole board starts from (a tag
   * edited everywhere, tagEdits.ts). The tag changes are idempotent, so one the listing has already
   * changes nothing.
   */
  boardOver(listed: DeckBoard, since: number): DeckBoard {
    const state: BoardState = { board: listed, stacks: this.core.confirmed.stacks };
    return this.core.shown(this.core.tagLog.since(state, since, (id) => this.resolveId(id))).board;
  }

  /**
   * Every change queued so far is stored on the device. False: the records are blocked or failing
   * (or the controller is disposed). Without records nothing outlives the controller: true.
   */
  async stored(): Promise<boolean> {
    const core = this.core;
    if (!core.records) return !core.disposed;
    return !core.disposed && !core.records.blocked && await core.records.stored();
  }

  clearError() {
    this.core.publish({ error: undefined });
  }

  recoverTitle(title: string) {
    this.core.publish({
      recoveredTitle: title,
      notice: 'This card is no longer available. Tap Add to resume your title in a new card.',
    });
  }

  clearRecoveredTitle() {
    this.core.publish({ recoveredTitle: undefined });
  }

  clearNotice(id = this.core.snapshot.noticeId) {
    if (id === undefined || id !== this.core.snapshot.noticeId) return;
    this.core.publish({ notice: undefined });
  }

  /** The server id for a temporary id once it is known (otherwise the id itself). */
  resolveId(id: number): number {
    return this.core.resolveId(id);
  }

  /** A card of the current snapshot (temporary ids accepted). */
  card(id: number): DeckCard | undefined {
    return this.core.card(id);
  }

  /** An op waits on this conflict (it counts in `pending`). */
  holdsConflict(conflictId: string): boolean {
    return this.core.queue.heldOn(conflictId) !== undefined;
  }

  /** The ops waiting to be sent, oldest first, held and refused ones too (a copy). */
  queuedOps(): readonly DeckOp[] {
    return [...this.core.queue.ops];
  }

  cardsOf(stackId: number): DeckCard[] {
    return this.core.snapshot.stacks.find((s) => s.id === this.resolveId(stackId))?.cards ?? [];
  }

  // -- loading and sending ---------------------------------------------------------------------

  /**
   * Fetches the board's stacks, cards and labels (pull to refresh). Pending writes stay on top, and
   * a queue that waited (e.g. offline) is sent again.
   */
  refresh(): Promise<void> {
    return this.sync.refresh();
  }

  /**
   * Queued ops wait after a failure another try may get past (offline, a 5xx or 429, a timeout, a
   * conflict that couldn't be stored): the sync scheduler's backoff flushes the board again.
   * Refused or held ops (they wait for the user) and a paused sign-in are not stalled.
   */
  stalled(): boolean {
    return this.sync.stalled();
  }

  /** Sends the queue (also one that waited, e.g. offline) and resolves when the worker stops. */
  flush(): Promise<void> {
    return this.sync.flush();
  }

  // -- persistence -----------------------------------------------------------------------------

  /**
   * Restores the stored queue, id map and confirmed board once (later calls share the first run;
   * reads and the worker wait for it). A board read before shows as loaded. Never rejects:
   * unreadable records block sending and set `storage`.
   */
  hydrate(): Promise<void> {
    return this.sync.hydrate();
  }

  /** Resolves when every change recorded so far is stored (waits through failed, retried writes). */
  persisted(): Promise<void> {
    return this.core.records?.persisted() ?? Promise.resolve();
  }

  /**
   * Ends the holds whose conflict the `ConflictCenter` doesn't have (lost in a crash between the
   * two writes, or no center at all), so their ops go out. Call once after both the center and this
   * board have hydrated. Returns how many were released.
   */
  releaseOrphanHolds(): number {
    const core = this.core;
    const released = core.queue.releaseOrphans((id) => core.holds.has(id));
    if (!released) return 0;
    core.log(`conflict: released ${released} holds without a conflict`);
    core.publish();
    this.sync.kick();
    return released;
  }

  /**
   * The account is gone (signed out or closed): nothing more is sent or stored (a failed write's
   * retry stops). The records are left as they are.
   */
  dispose(): void {
    this.core.disposed = true;
    this.core.records?.dispose();
    this.core.holds.dispose();
  }

  // -- the queue -------------------------------------------------------------------------------

  /** Queues the op (or merges it into a queued edit). Returns the queued op's id; undefined: nothing queued. */
  private enqueue(body: NewDeckOp, meta: OpMeta): string | undefined {
    const core = this.core;
    if (core.snapshot.removed || core.disposed) return undefined;
    if (body.kind === 'editCard') {
      const merged = core.queue.coalesce(body, core.running, this.card(body.cardId)?.title ?? body.base.title);
      if (merged) {
        if (merged.op.hold) core.holds.noteEdit(merged.op.opId);
        // A refused one goes out again with the edit: the board is read first.
        if (merged.retried) core.stale = true;
        core.publish();
        this.sync.kick();
        this.options.onEdit?.();
        return merged.op.opId;
      }
    }
    const { opId } = core.queue.push(body, meta);
    core.publish();
    this.sync.kick();
    this.options.onEdit?.();
    return opId;
  }

  /**
   * Queues planned ops as they are (e.g. labels.ts `planLabelEdit` for a tag renamed or deleted
   * everywhere). Returns the ids of the ops queued.
   */
  queueOps(ops: readonly NewDeckOp[]): string[] {
    return ops.flatMap((op) => this.enqueue(op, { what: describe(op) }) ?? []);
  }

  /**
   * The board, made here under its temporary id, was created on the server as `id`: its records
   * and conflicts move there, and its queue is sent from then on (the board is read first). `done`
   * (the board list forgetting the move) is stored in the same batch. Rejects (nothing moved) when
   * the device store fails; the board list tries again.
   */
  async boardCreated(id: number, done: RecordBatch = { puts: [], deletes: [] }): Promise<void> {
    const core = this.core;
    const from = this.boardId;
    if (from >= 0 || core.disposed) return;
    await this.hydrate();
    const center = this.options.conflicts;
    const owner = { kind: 'board', id: from } as const;
    const move = (conflict: Conflict) => movedConflict(conflict, from, id);
    // Resolvable under the server id the moment the conflicts are there.
    const handover = core.holds.handOver(id);
    // Once stored: the queue names the server id (its records' marks wait for the move to end).
    const stored = () => {
      for (const op of core.queue.ops) {
        const moved = movedOp(op, from, id);
        if (moved !== op) core.queue.replace(moved);
      }
      handover.done();
    };
    const write = async (batch: RecordBatch) => {
      const all = { puts: [...batch.puts, ...done.puts], deletes: [...batch.deletes, ...done.deletes] };
      if (center) return center.moveOwner(owner, move, all, stored);
      await this.options.records?.batch(all.puts, all.deletes);
      stored();
    };
    try {
      if (core.records) await core.records.moveTo(id, write);
      else await write({ puts: [], deletes: [] });
    } catch (err) {
      handover.undo();
      throw err;
    }
    core.confirmed = { ...core.confirmed, board: { ...core.confirmed.board, id } };
    core.stale = true;
    core.publish();
    this.sync.kick();
  }

  /**
   * #48: the board as listed no longer gives a right some queued change needs (edit rights for
   * cards; manage rights for columns, tags and the board): the queue waits on a readOnly conflict
   * (Try Again, Discard; the texts to Copy) rather than each change being refused.
   */
  async holdForRights(board: Pick<DeckBoard, 'canEdit' | 'canManage'>): Promise<void> {
    const core = this.core;
    await this.hydrate();
    const ops = core.queue.ops;
    if (core.disposed || !lacksRights(ops, board) || ops.some((op) => op.hold?.board)) return;
    const op = ops.find((o) => !o.hold && o.refused === undefined && o.opId !== core.running);
    if (!op) return;
    const object = { type: 'board' as const, id: this.boardId, title: core.snapshot.board.title, where: 'Boards' };
    await this.sync.holdOn(op, { kind: 'readOnly', object, options: RIGHTS_LOST, hold: { board: true } });
  }

  // -- refused ops and conflicts -----------------------------------------------------------------

  /** Sends a refused op again (Retry); its attempts start over and the board is read first. */
  retryOp(opId: string) {
    if (!this.core.queue.retry(opId)) return;
    this.core.stale = true;
    this.core.publish();
    this.sync.kick();
  }

  /**
   * Gives up a queued op (Discard): its effect rolls back, and what needs its item goes with it. A
   * comment's text goes back to its card's composer when that is empty.
   */
  discardOp(opId: string) {
    const core = this.core;
    const op = core.queue.get(opId);
    if (opId === core.running || !core.queue.discard(opId)) return;
    if (op?.kind === 'addComment' && !core.comments.text(op.cardId).trim()) core.comments.set(op.cardId, op.message);
    // The conflict that couldn't be stored is moot once its op is gone.
    if (core.unstoredConflict !== undefined && !core.queue.get(core.unstoredConflict)) core.unstoredConflict = undefined;
    core.publish();
    this.sync.kick();
  }

  /** The `ConflictCenter`'s resolution of one of this board's conflicts: a local change (conflicts.ts). */
  private async resolveConflict(conflict: Conflict, resolution: Resolution): Promise<void> {
    const core = this.core;
    const op = core.queue.heldOn(conflict.id);
    // No op waits on it (it was discarded, or a crash came before the hold was stored): nothing to apply.
    if (!op) return;
    const plan = planResolution(conflict, resolution, op, { temp: () => core.nextTemp--, view: core.view() });
    core.queue.applyPlan(op, plan);
    // The board is gone: its comment drafts went into the conflict's texts (`BoardSync.lostWithBoard`).
    if (plan.dropAll) core.comments.forgetAll();
    if (plan.refresh) core.needsRefresh = true;
    core.publish();
    this.sync.kick();
  }

  // -- cards -----------------------------------------------------------------------------------

  /** Adds a card at the bottom of the stack. Returns its temporary id. */
  createCard(stackId: number, title: string, fields: Pick<CardEdit, 'description' | 'duedate'> = {}): number {
    const tempId = this.core.nextTemp--;
    const stack = this.core.snapshot.stacks.find((x) => x.id === this.resolveId(stackId));
    this.enqueue({
      kind: 'createCard', tempId, stackId: this.resolveId(stackId), title,
      order: stack ? nextOrder(stack.cards) : 0, fields: withoutUndefined(fields), ...(stack ? { column: stack.title } : {}),
    }, { what: `add "${title}"` });
    return tempId;
  }

  descriptionDraft(cardId: number) {
    return this.core.drafts.get(cardId);
  }

  discardDescription(cardId: number) {
    if (this.descriptionDraft(cardId)?.pending) return;
    this.core.drafts.delete(cardId);
    this.core.publish();
  }

  saveDescription(cardId: number, draft: DescriptionDraft) {
    if (this.descriptionDraft(cardId)?.pending) return;
    const pending = !!this.card(cardId) && !this.core.snapshot.removed;
    this.core.drafts.set(cardId, draft, pending);
    if (!pending) {
      this.core.publish({ notice: 'Couldn’t save description. Card unavailable.' });
      return;
    }
    this.queueEdit(cardId, { description: draft.markdown }, draft);
  }

  /** Title, description (Markdown) and due ("YYYY-MM-DD", a UTC instant, or null). */
  updateCard(cardId: number, patch: CardEdit): void {
    this.queueEdit(cardId, patch);
  }

  /** Every edit's base is the card as shown (queued changes included): the merge compares the cloud with it. */
  private queueEdit(cardId: number, patch: CardEdit, draft?: DescriptionDraft) {
    const card = this.card(cardId);
    const fields = withoutUndefined(patch);
    if (!card || Object.keys(fields).length === 0) return;
    this.enqueue({
      kind: 'editCard', cardId: this.resolveId(cardId), base: card, fields,
      // A comment readback or queued write can advance the version while
      // the open editor still displays an earlier description.
      ...(draft ? { openedDescription: draft.original } : {}),
    }, { what: `save "${fields.title ?? card.title}"` });
  }

  setDone(cardId: number, done: boolean): void {
    const card = this.card(cardId);
    if (!card) return;
    this.enqueue({
      kind: 'editCard', cardId: this.resolveId(cardId), base: card,
      fields: { done: done ? this.core.now().toISOString() : null },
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
    const target = this.core.snapshot.stacks.find((s) => s.id === this.resolveId(stackId));
    this.enqueue({
      kind: 'moveCard', cardId: this.resolveId(cardId), base: card, stackId: this.resolveId(stackId), index,
      at: this.core.now().toISOString(), ...(target ? { column: target.title } : {}),
    }, { what: `move "${card.title}"` });
  }

  // -- stacks ----------------------------------------------------------------------------------

  /** Adds a stack at the end. Returns its temporary id. */
  createStack(title: string): number {
    const tempId = this.core.nextTemp--;
    this.enqueue(
      { kind: 'createStack', tempId, title, order: nextOrder(this.core.snapshot.stacks) },
      { what: `add the column "${title}"` },
    );
    return tempId;
  }

  /** Renames a stack to `title` trimmed; a name that only differs in surrounding spaces writes nothing. */
  renameStack(stackId: number, name: string): void {
    const stack = this.core.snapshot.stacks.find((s) => s.id === this.resolveId(stackId));
    const title = name.trim();
    if (!stack || stack.title.trim() === title) return;
    this.enqueue(
      { kind: 'renameStack', stackId: stack.id, base: stack.title, title },
      { what: `rename the column "${stack.title}"` },
    );
  }

  deleteStack(stackId: number): void {
    const stack = this.core.snapshot.stacks.find((s) => s.id === this.resolveId(stackId));
    if (!stack) return;
    this.enqueue({ kind: 'deleteStack', stackId: stack.id, base: stack }, { what: `delete the column "${stack.title}"` });
  }

  /** Moves a stack to final index `toIndex`; only the stacks whose order changes are written. */
  moveStack(stackId: number, toIndex: number): void {
    const stack = this.core.snapshot.stacks.find((s) => s.id === this.resolveId(stackId));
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
    this.enqueue({ kind: 'updateBoard', base: this.core.snapshot.board, patch }, { what: 'update the board' });
  }

  archiveBoard() {
    this.enqueue({ kind: 'archiveBoard', base: this.core.snapshot.board, ...this.shownCards() }, { what: 'archive the board' });
  }

  deleteBoard() {
    this.enqueue({ kind: 'deleteBoard', base: this.core.snapshot.board, ...this.shownCards() }, { what: 'delete the board' });
  }

  /**
   * The cards shown: cards the cloud adds beyond them ask before the board goes (#47). A board
   * never loaded here (removed from Home) showed none, so nothing is compared.
   */
  private shownCards(): { cards?: number[] } {
    const { snapshot } = this.core;
    if (!snapshot.loadedOnce) return {};
    return { cards: snapshot.stacks.flatMap((s) => s.cards.map((c) => c.id)) };
  }

  // -- comments --------------------------------------------------------------------------------

  onCommentDraft(cardId: number, changed: () => void) {
    return this.core.comments.onChange(cardId, changed);
  }

  onCommentClear(cardId: number, clear: (submitted: string) => void) {
    return this.core.comments.onClear(cardId, clear);
  }

  commentDraft(id: number) {
    return this.core.comments.text(id);
  }

  commentRevision(id: number) {
    return this.core.comments.revision(id);
  }

  setCommentDraft(id: number, text: string) {
    this.core.comments.set(id, text);
  }

  /**
   * Lists the card's comments (after sending what is queued) and keeps the listing, also on this
   * device's records. When they can't be read (offline), the last listing is the answer, if any.
   */
  async listComments(cardId: number): Promise<DeckComment[]> {
    const core = this.core;
    await this.flush();
    const id = this.resolveId(cardId);
    // A card not created yet has no comments.
    if (id < 0) return [];
    const generation = core.comments.asking(id);
    try {
      const card = findCard(core.confirmed, id);
      const listed = await runInSession(this.api.session, () =>
        this.api.listComments({ boardId: this.boardId, stackId: card?.stackId ?? 0, cardId: id }));
      const { listing, outdated } = core.comments.answered(id, generation, listed);
      core.publish();
      // Kept for want of a newer one: read again, it may miss a change sent meanwhile.
      if (outdated) void this.listComments(id).catch(() => undefined);
      return listing;
    } catch (err) {
      const cached = core.comments.listing(id);
      if (cached) return cached;
      throw err;
    }
  }

  /**
   * The card's comments as shown: the last listing with the queued adds, edits and deletes on top
   * (comments.ts `commentView`). The same object until either changes.
   */
  commentView(cardId: number): CommentView {
    const id = this.resolveId(cardId);
    const ops = this.core.queue.ops.filter((op) => isComment(op) && this.resolveId(cardOf(op)!) === id);
    return this.core.comments.view(id, ops);
  }

  /**
   * Queues a comment change; it is sent in turn (now, or once the board can be reached). An added
   * comment's draft is cleared (the text is in the queue) unless it changed since. Resolves true when
   * the change was queued.
   */
  async writeComment(cardId: number, change: CommentChange): Promise<boolean> {
    const comments = this.core.comments;
    const id = this.resolveId(cardId);
    let body: NewDeckOp;
    switch (change.kind) {
      case 'add':
        if (!change.message.trim()) return false;
        body = { kind: 'addComment', cardId: id, message: change.message, draftRev: comments.revision(id) };
        break;
      case 'edit':
        body = { kind: 'editComment', cardId: id, commentId: change.id, base: change.base, message: change.message };
        break;
      case 'delete':
        body = { kind: 'deleteComment', cardId: id, commentId: change.id };
        break;
    }
    const revision = comments.revision(id);
    if (this.enqueue(body, { what: describe(body) }) === undefined) return false;
    if (change.kind === 'add') comments.sent(id, revision);
    return true;
  }

  // -- labels (the UI calls them tags; notices say "tag") --------------------------------------

  /** Adds a board label. Returns its temporary id, or undefined (with a notice) when refused. */
  createLabel(title: string, color: string): number | undefined {
    if (this.core.snapshot.board.labels.some((l) => l.title === title)) {
      this.core.publish({ notice: `A tag named "${title}" already exists.` });
      return undefined;
    }
    let hex: string;
    try {
      hex = normalizeColor(color);
    } catch (err) {
      this.core.publish({ notice: userMessage(err) });
      return undefined;
    }
    const tempId = this.core.nextTemp--;
    this.enqueue({ kind: 'createLabel', tempId, title, color: hex }, { what: `add the tag "${title}"` });
    return tempId;
  }

  /** Renames and/or recolours a label. Only the fields given are sent and shown changed. */
  updateLabel(id: number, edit: { title?: string; color?: string }) {
    const { title, color } = edit;
    const labelId = this.resolveId(id);
    if (title !== undefined && this.core.snapshot.board.labels.some(l => l.id !== labelId && l.title === title)) {
      this.core.publish({ notice: `A tag named "${title}" already exists.` });
      return;
    }
    const patch = {
      ...(title !== undefined ? { title } : {}),
      ...(color !== undefined ? { color: normalizeColor(color) } : {}),
    };
    if (!Object.keys(patch).length) return;
    const base = this.core.snapshot.board.labels.find((l) => l.id === labelId) ?? null;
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

  /** The card's whole label set, relative to the labels shown (the base). */
  private enqueueLabels(card: DeckCard, labels: number[]) {
    this.enqueue(
      { kind: 'editCard', cardId: card.id, base: card, fields: { labels }, shownLabels: card.labels.map((l) => l.id) },
      { what: `change the tags of "${card.title}"` },
    );
  }
}
