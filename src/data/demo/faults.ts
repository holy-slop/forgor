import {
  isAllDay, dueDate, localDayOf, mergeText, parseTodo, shiftDay, tokenize, updateTodoIcs, type Task, type TextUnit,
} from '../../model';
import type { AccountStore } from '../accountStore';
import type { DeckBoardController } from '../deck/boardController';
import type { MemoryDeckServer } from '../deck/memoryServer';
import type { DeckOp } from '../deck/ops';
import { HttpError } from '../errors';
import type { MemoryTodoStore } from '../memoryStore';
import type { ManualConnectivity } from '../sync/connectivity';
import type { SyncScheduler } from '../sync/scheduler';
import type { MemoryListCollections } from './collections';

export interface DemoFaultsDeps {
  /** The demo scheduler's connectivity: going online runs a pass. */
  connectivity: ManualConnectivity;
  /** The switch the memory servers read (`network`): off, every request fails as `fetch` does offline. */
  network: { online: boolean };
  todos: MemoryTodoStore;
  lists: MemoryListCollections;
  deck: MemoryDeckServer;
  store: AccountStore;
  /** The demo's live board controllers (their queued ops say which cards are pending). */
  boards: () => readonly DeckBoardController[];
  /** Runs a pass after a change the device should notice (a list hidden, cloud edits while online). */
  sync: Pick<SyncScheduler, 'run'>;
  now?: () => Date;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const ADDED = 'Added in the cloud.';

/** A token with text (not only whitespace). */
const solid = (token: string) => token.trim() !== '';

/** The token as another device changed it: a word changes case, a line gets a note. */
function cloudToken(token: string, unit: TextUnit): string {
  if (unit === 'lines') {
    const [, text, end] = /^(.*?)(\r?\n)?$/s.exec(token)!;
    return `${text} (edited in the cloud)${end ?? ''}`;
  }
  if (token.toUpperCase() !== token) return token.toUpperCase();
  if (token.toLowerCase() !== token) return token.toLowerCase();
  return `(${token})`;
}

/**
 * A cloud version of `base` the three-way merge with `mine` can't settle (the editor asks): the
 * words or lines `mine` changed, changed differently. With `mine` equal to `base`, an addition at
 * the end, which merges.
 */
export function overlappingEdit(base: string, mine: string, unit: TextUnit): string {
  if (mine === base) {
    if (unit === 'words') return base ? `${base} (cloud)` : 'Cloud';
    return !base ? ADDED : base.endsWith('\n') ? base + ADDED : `${base}\n${ADDED}`;
  }
  const b = tokenize(base, unit);
  const m = tokenize(mine, unit);
  let from = 0;
  while (from < b.length && from < m.length && b[from] === m[from]) from++;
  let suffix = 0;
  while (suffix < b.length - from && suffix < m.length - from && b[b.length - 1 - suffix] === m[m.length - 1 - suffix]) suffix++;
  const to = b.length - suffix;
  const asks = (cloud: string) => cloud !== base && cloud !== mine && mergeText(base, mine, cloud, unit).merged === undefined;
  // The same change in the same place, its text changed: an edit or insertion meets one of its own.
  const mineChanged = m.slice(from, m.length - suffix);
  // Only whitespace changed: the cloud changes that whitespace too, with a word (or line) in it. A
  // word sits between mine's whitespace, which differs from the base's, so it replaces the same spot.
  const spaced = !mineChanged.some(solid);
  const put = mineChanged.map((t) =>
    solid(t) ? cloudToken(t, unit) : !spaced ? t : unit === 'words' ? `${t}(cloud)${t}` : `(cloud)${/\r?\n$/.exec(t)?.[0] ?? ''}`);
  const same = [...b.slice(0, from), ...put, ...b.slice(to)].join('');
  if (asks(same)) return same;
  // A removal: the removed words or lines are changed instead.
  const changed = b.map((t, i) => (i >= from && i < to && solid(t) ? cloudToken(t, unit) : t)).join('');
  if (asks(changed)) return changed;
  const all = b.map((t) => (solid(t) ? cloudToken(t, unit) : t)).join('');
  return all !== base && all ? all : unit === 'words' ? 'Cloud' : ADDED;
}

/** A later schedule: `days` on, or that many days from yesterday when there was none (1: today). */
function laterSchedule(task: Task, now: Date, days = 1): Pick<Task, 'due' | 'start'> {
  const shift = (value: string | undefined) => {
    if (value === undefined) return undefined;
    return isAllDay(value) ? shiftDay(value, days) : new Date(dueDate(value).getTime() + days * DAY_MS).toISOString();
  };
  return task.due ? { due: shift(task.due), start: shift(task.start) } : { due: shiftDay(localDayOf(now), days - 1), start: task.start };
}

const scheduleKey = (t: Pick<Task, 'due' | 'start' | 'recurrence'>) => JSON.stringify([t.due, t.start, t.recurrence ?? null]);

/**
 * The cloud's change to the first pending reminder, aimed at a field the user changed so the merge
 * asks: the title or notes (overlapping words or lines), the schedule or the URL (another value).
 * Deleted here, any change asks. A change only to fields that never conflict (completion, tags,
 * order) gets a title edit, which merges.
 */
function aimedEdit({ base, mine }: Pick<PendingTask, 'base' | 'mine'>, now: Date): Partial<Task> {
  if (mine && mine.title !== base.title) return { title: overlappingEdit(base.title, mine.title, 'words') };
  if (mine && (mine.notes ?? '') !== (base.notes ?? '')) {
    return { notes: overlappingEdit(base.notes ?? '', mine.notes ?? '', 'lines') };
  }
  if (mine && scheduleKey(mine) !== scheduleKey(base)) {
    const later = laterSchedule(base, now);
    return scheduleKey({ ...base, ...later }) !== scheduleKey(mine) ? later : laterSchedule(base, now, 2);
  }
  if (mine && (mine.url ?? '') !== (base.url ?? '')) {
    const url = `${base.url ?? 'https://example.org/'}#cloud`;
    return { url: url !== mine.url ? url : `${url}-2` };
  }
  return { title: overlappingEdit(base.title, base.title, 'words') };
}

const plural = (n: number, word: string) => (n === 1 ? `1 ${word}` : `${n} ${word}s`);

/** "Changed 3 reminders and 2 cards in the cloud." */
function cloudEditSummary(counts: { reminders: number; cards: number; columns: number }): string {
  const parts = [
    counts.reminders && plural(counts.reminders, 'reminder'),
    counts.cards && plural(counts.cards, 'card'),
    counts.columns && plural(counts.columns, 'column'),
  ].filter((part): part is string => !!part);
  if (!parts.length) return 'There was nothing to change in the cloud.';
  const listed = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
  return `Changed ${listed} in the cloud.`;
}

interface PendingTask {
  objectUrl: string;
  /** The task as the cloud has it now. */
  cloud: Task;
  /** The version the device's change is based on. */
  base: Task;
  /** The device's copy (absent: deleted here). */
  mine?: Task;
}

interface PendingCard {
  boardId: number;
  cardId: number;
  op: Extract<DeckOp, { kind: 'editCard' | 'moveCard' }>;
  controller: DeckBoardController;
}

/**
 * Demo mode's network switch and fault hooks (docs/development.md, "Demo menu", backlog item 1), so
 * every kind of conflict and recovery can be produced on the phone without an account:
 *
 * - `setOnline`: the memory servers throw what `fetch` throws offline; going online runs a pass.
 * - `simulateCloudEdits`: edits made "on another device", aimed at what the user has pending (in
 *   the cloud's order): the first pending reminder changed where the user changed it (`aimedEdit`),
 *   the second deleted, the third rescheduled; the first edited card's description (or title)
 *   overlapping, the first moved card moved to another column, the second moved card's target
 *   column deleted, the second edited card archived. Without pending work it edits the first open
 *   reminder's notes and the first card's description, which merge with the user's next edits.
 * - `failNextMove`: the next MOVE between lists fails (server trouble): Move Results, Retry Move.
 * - `hideList`: a list leaves the listing (List Unavailable while it is open, its typed titles
 *   kept); the next full refresh (pull to refresh) lists it again.
 */
export class DemoFaults {
  private hideTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly now: () => Date;

  constructor(private readonly deps: DemoFaultsDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  get online(): boolean {
    return this.deps.network.online;
  }

  /** Subscribes to the switch (the menu's Go Offline / Go Online). */
  subscribe = (listener: () => void): (() => void) => this.deps.connectivity.subscribe(() => listener());

  setOnline(online: boolean): void {
    this.deps.network.online = online;
    this.deps.connectivity.set(online);
  }

  /** The next MOVE between lists fails once with server trouble (a fresh move isn't queued on it). */
  failNextMove(): void {
    this.deps.todos.failNextMove = new HttpError('Moving the task failed (HTTP 503)', 503);
  }

  /** The list `hideList` hides without a URL: the first one shown. */
  private firstList(): string | undefined {
    return this.deps.store.getSnapshot().lists[0]?.url;
  }

  /** Hides the list (the first one when omitted) and runs a pass, so the device notices. */
  async hideList(url = this.firstList()): Promise<void> {
    if (!url) return;
    this.deps.lists.hidden.add(url);
    await this.deps.sync.run();
  }

  /**
   * Hides the list after `delayMs` (time to open it and start typing: the menu is on Home). Returns
   * the list's name, or undefined without lists.
   */
  hideListLater(delayMs: number, url = this.firstList()): string | undefined {
    if (!url) return undefined;
    if (this.hideTimer !== undefined) clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => {
      this.hideTimer = undefined;
      void this.hideList(url);
    }, delayMs);
    return this.deps.store.listInfo(url)?.displayName ?? '';
  }

  /** The demo's sync pass is about to list the lists: a full one lists the hidden ones again. */
  refreshing(full: boolean): void {
    if (full) this.deps.lists.hidden.clear();
  }

  dispose(): void {
    if (this.hideTimer !== undefined) clearTimeout(this.hideTimer);
    this.hideTimer = undefined;
  }

  // -- cloud edits ------------------------------------------------------------------------------

  /** Makes the scripted edits in the cloud; returns what changed, for an alert. */
  async simulateCloudEdits(): Promise<string> {
    const now = this.now();
    const reminders = this.editReminders(now);
    const { cards, columns } = this.editCards();
    if (this.online) await this.deps.sync.run();
    return cloudEditSummary({ reminders, cards, columns });
  }

  /** The reminders with unsent changes (also deleted ones), in the cloud's order. */
  private pendingTasks(): PendingTask[] {
    const { store, todos } = this.deps;
    const lists = new Set(store.getSnapshot().lists.map((l) => l.url));
    const pending: PendingTask[] = [];
    for (const [objectUrl, { ics }] of todos.objects) {
      const listUrl = objectUrl.slice(0, objectUrl.lastIndexOf('/') + 1);
      if (!lists.has(listUrl)) continue;
      const cloud = parseTodo(ics)?.task;
      if (!cloud) continue;
      const controller = store.controllerFor(listUrl);
      if (!controller.hasPendingWrite(cloud.uid) && !controller.isHeld(cloud.uid)) continue;
      pending.push({
        objectUrl,
        cloud,
        base: controller.serverEntry(cloud.uid)?.task ?? cloud,
        mine: controller.getSnapshot().ui.tasks[cloud.uid],
      });
    }
    return pending;
  }

  /** The first open reminder in the cloud's order, in a list that is shown. */
  private firstOpenTask(): { objectUrl: string; cloud: Task } | undefined {
    const lists = new Set(this.deps.store.getSnapshot().lists.map((l) => l.url));
    for (const [objectUrl, { ics }] of this.deps.todos.objects) {
      const cloud = parseTodo(ics)?.task;
      if (cloud && !cloud.completed && lists.has(objectUrl.slice(0, objectUrl.lastIndexOf('/') + 1))) {
        return { objectUrl, cloud };
      }
    }
    return undefined;
  }

  private writeTask(objectUrl: string, cloud: Task, patch: Partial<Task>, now: Date) {
    this.deps.todos.tamper(objectUrl, (ics) => updateTodoIcs(ics, cloud, { ...cloud, ...patch }, now).ics);
  }

  private editReminders(now: Date): number {
    const [first, second, third] = this.pendingTasks();
    if (!first) {
      const open = this.firstOpenTask();
      if (!open) return 0;
      const notes = open.cloud.notes ?? '';
      this.writeTask(open.objectUrl, open.cloud, { notes: overlappingEdit(notes, notes, 'lines') }, now);
      return 1;
    }
    this.writeTask(first.objectUrl, first.cloud, aimedEdit(first, now), now);
    if (second) this.deps.todos.tamperDelete(second.objectUrl);
    if (third) this.writeTask(third.objectUrl, third.cloud, laterSchedule(third.cloud, now), now);
    return 1 + (second ? 1 : 0) + (third ? 1 : 0);
  }

  /** The cards with a queued edit or move (each card once per kind), oldest first. */
  private pendingCards(): { edits: PendingCard[]; moves: PendingCard[] } {
    const edits: PendingCard[] = [];
    const moves: PendingCard[] = [];
    for (const controller of this.deps.boards()) {
      for (const op of controller.queuedOps()) {
        if (op.kind !== 'editCard' && op.kind !== 'moveCard') continue;
        const cardId = controller.resolveId(op.cardId);
        const card = cardId > 0 ? this.deps.deck.card(cardId) : undefined;
        if (!card || card.deletedAt || card.archived) continue;
        const into = op.kind === 'editCard' ? edits : moves;
        if (!into.some((p) => p.cardId === cardId)) into.push({ boardId: card.boardId, cardId, op, controller });
      }
    }
    return { edits, moves };
  }

  private editCards(): { cards: number; columns: number } {
    const { edits, moves } = this.pendingCards();
    if (!edits.length && !moves.length) return { cards: this.editFirstCard() ? 1 : 0, columns: 0 };
    const changed = new Set<number>();
    let columns = 0;
    const [edit, archive] = edits;
    if (edit && edit.op.kind === 'editCard') {
      const { op } = edit;
      const base = op.base;
      if (op.fields.description === undefined && op.fields.title !== undefined) {
        if (this.putCard(edit.cardId, { title: overlappingEdit(base.title, op.fields.title, 'words') })) changed.add(edit.cardId);
      } else {
        const from = op.openedDescription ?? base.description;
        const description = overlappingEdit(from, op.fields.description ?? from, 'lines');
        if (this.putCard(edit.cardId, { description })) changed.add(edit.cardId);
      }
    }
    const [move, intoGone] = moves;
    const used = new Set<number>();
    if (move && move.op.kind === 'moveCard') {
      const { op, controller } = move;
      const mine = controller.resolveId(op.stackId);
      used.add(mine);
      const other = this.stacks(move.boardId).find((id) => id !== op.base.stackId && id !== mine);
      if (other !== undefined && this.serve('ocs', 'PUT', `/apps/deck/api/v1.0/cards/${move.cardId}/reorder`,
        { stackId: other, order: 0 })) {
        used.add(other);
        changed.add(move.cardId);
      }
    }
    if (intoGone && intoGone.op.kind === 'moveCard') {
      const { op, controller } = intoGone;
      const target = controller.resolveId(op.stackId);
      if (target > 0 && !used.has(target) && target !== op.base.stackId &&
        this.serve('rest', 'DELETE', `/boards/${intoGone.boardId}/stacks/${target}`)) columns++;
    }
    if (archive) {
      const card = this.deps.deck.card(archive.cardId);
      if (card && !card.deletedAt && !card.archived &&
        this.serve('rest', 'PUT', `/boards/${card.boardId}/stacks/${card.stackId}/cards/${card.id}/archive`)) {
        changed.add(archive.cardId);
      }
    }
    return { cards: changed.size, columns };
  }

  /** Without pending cards: a line added to the first card's description (it merges). */
  private editFirstCard(): boolean {
    const boards = this.serve('rest', 'GET', '/boards') as { id: number; archived: boolean; deletedAt: number }[] | undefined;
    for (const board of boards ?? []) {
      if (board.archived || board.deletedAt) continue;
      for (const stackId of this.stacks(board.id)) {
        const stack = (this.serve('rest', 'GET', `/boards/${board.id}/stacks/${stackId}`) ?? {}) as { cards?: { id: number }[] };
        const first = stack.cards?.[0];
        const card = first && this.deps.deck.card(first.id);
        if (card) return this.putCard(card.id, { description: overlappingEdit(card.description, card.description, 'lines') });
      }
    }
    return false;
  }

  /** The board's live column ids, in order. */
  private stacks(boardId: number): number[] {
    const stacks = this.serve('rest', 'GET', `/boards/${boardId}/stacks`) as { id: number }[] | undefined;
    return (stacks ?? []).map((s) => s.id);
  }

  /** A full card PUT as another client sends it, with `patch` over the card as the cloud has it. */
  private putCard(cardId: number, patch: { title?: string; description?: string }): boolean {
    const card = this.deps.deck.card(cardId);
    if (!card) return false;
    const body = {
      title: card.title, type: card.type, owner: card.owner, description: card.description, order: card.order,
      duedate: card.duedate, startdate: card.startdate, done: card.done, ...patch,
    };
    return this.serve('rest', 'PUT', `/boards/${card.boardId}/stacks/${card.stackId}/cards/${cardId}`, body) !== undefined;
  }

  /** A request from another client: not stopped by the network switch. Undefined when refused. */
  private serve(api: 'rest' | 'ocs', method: 'GET' | 'PUT' | 'DELETE', path: string, body?: unknown): unknown {
    try {
      return this.deps.deck.serve({ api, method, path, body }) ?? true;
    } catch {
      return undefined;
    }
  }
}
