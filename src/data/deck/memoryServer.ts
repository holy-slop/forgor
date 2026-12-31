/**
 * An in-memory Deck server: answers the client's REST and OCS requests (transport.ts) with the
 * behaviour measured on Deck 1.19.3 (R3 Part A, live results in Part E), so the real client code
 * runs unchanged against the demo server and in tests:
 * - card PUT is a full overwrite: omitted description/order/duedate/startdate/done are wiped,
 *   archived is kept, title/type/owner are required (E.3); the URL stack becomes the card's stack;
 * - dates keep the digits of an offset and drop the offset (E.5);
 * - REST reorder takes the target stack from the URL and ignores a body stackId, OCS reorder takes
 *   it from the body (E.4); the target stack is renumbered (order.ts), done columns set/clear done;
 * - assigning a label twice duplicates it, one remove removes both (E.6);
 * - unknown ids answer 403, unknown comments 404, writes on an archived board 500;
 * - a board seeded with `canManage: false` (shared without MANAGE) lists `PERMISSION_MANAGE: false`
 *   and refuses label, stack and board changes with 403; cards and comments need only EDIT/READ;
 * - a board seeded (or `setRights`) with `canEdit: false` (shared read-only) lists
 *   `PERMISSION_EDIT: false` and refuses card writes with 403 too;
 * - comments are listed newest first with limit (max 200) and offset; only authors edit/delete.
 * Every write bumps `lastModified` (strictly increasing seconds here, so tests see each change).
 */
import { HttpError } from '../errors';
import { reorderValues } from './order';
import type { RawBoard, RawCard, RawComment, RawLabel, RawStack } from './raw';
import { deckHttpError, type DeckRequest, type DeckTransport } from './transport';

export interface MemoryDeckUser {
  uid: string;
  displayName: string;
}

export interface MemoryDeckOptions {
  /** The signed-in user (card owner, comment author). */
  user?: MemoryDeckUser;
  now?: () => Date;
  /**
   * Test seam (see `DeckGate`): awaited before each request is served; a rejection or throw
   * fails the request, which is still logged in `calls`.
   */
  beforeRequest?: (req: DeckRequest) => void | Promise<void>;
  /** The device's network (`MemoryDeckServer.network`). */
  network?: { online: boolean };
}

interface Board {
  id: number;
  title: string;
  color: string;
  archived: boolean;
  deletedAt: number;
  lastModified: number;
  owner: string;
  /** PERMISSION_MANAGE: labels, stacks and the board itself can be changed. */
  canManage: boolean;
  /** PERMISSION_EDIT: cards can be changed. */
  canEdit: boolean;
  /** Who it is shared with (`RawParticipant.type`); missing in states saved before it existed. */
  shares?: { type: number; participant: string }[];
}

interface Label {
  id: number;
  boardId: number;
  title: string;
  color: string;
  lastModified: number;
}

interface Stack {
  id: number;
  boardId: number;
  title: string;
  order: number;
  deletedAt: number;
  lastModified: number;
  isDoneColumn: boolean;
}

interface Card {
  id: number;
  stackId: number;
  title: string;
  description: string;
  type: string;
  order: number;
  duedate: string | null;
  startdate: string | null;
  done: string | null;
  archived: boolean;
  deletedAt: number;
  lastModified: number;
  createdAt: number;
  owner: string;
  /** In assignment order; Deck allows duplicates. */
  labelIds: number[];
  /** How many files hang on it, and who it is assigned to (missing in states saved before they existed). */
  attachments?: number;
  assigned?: string[];
}

interface Comment {
  id: number;
  cardId: number;
  message: string;
  actorId: string;
  created: string;
  parentId: number;
}

/** `MemoryDeckServer.snapshot`: plain JSON, every table and counter (the user is the constructor's). */
export interface DeckServerState {
  users: [string, string][];
  boards: Board[];
  labels: Label[];
  stacks: Stack[];
  cards: Card[];
  comments: Comment[];
  nextId: number;
  clock: number;
}

type Body = Record<string, unknown>;
type Handler = (params: number[], body: Body, query: URLSearchParams) => unknown;

const DEFAULT_LABELS: [string, string][] = [
  ['Finished', '31CC7C'],
  ['To review', '317CCC'],
  ['Action needed', 'FF7A66'],
  ['Later', 'F1DB50'],
];

const DECK_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?(?:Z|[+-]\d{2}:?\d{2})?$/;

const bad = () => deckHttpError(400);
const forbidden = () => deckHttpError(403);
/** Deck's readable 500 (`StatusException`), with the server's message. */
const notAllowed = (message = 'Operation not allowed. This board is archived.') => deckHttpError(500, message);

function requireString(body: Body, key: string, max: number): string {
  const v = body[key];
  if (typeof v !== 'string' || v.trim() === '' || v.length > max) throw bad();
  return v;
}

function requireInt(body: Body, key: string): number {
  const v = body[key];
  if (typeof v !== 'number' || !Number.isInteger(v)) throw bad();
  return v;
}

/** Deck stores the wall-clock digits and drops the offset (E.5); responses carry +00:00. */
function storeDate(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') throw bad();
  const m = DECK_DATE.exec(value);
  if (!m) throw bad();
  return `${m[1]}-${m[2]}-${m[3]}T${m[4] ?? '00'}:${m[5] ?? '00'}:${m[6] ?? '00'}+00:00`;
}

const clone = <T>(value: T): T => (value === undefined ? value : JSON.parse(JSON.stringify(value)));

export class MemoryDeckServer {
  /** "METHOD path" of every request, OCS paths prefixed with "ocs:". */
  readonly calls: string[] = [];
  readonly user: MemoryDeckUser;
  readonly now: () => Date;
  /**
   * The device's network as the demo server switches it (Home's Demo submenu, Go Offline /
   * Go Online): while `online` is false every request fails with what `fetch` throws offline (still
   * logged in `calls`), before it is served.
   */
  network?: { online: boolean };
  /** Called after a write changed the server's state (also one made elsewhere): the demo server saves then. */
  changed?: () => void;
  private readonly users = new Map<string, string>();
  private readonly boards = new Map<number, Board>();
  private readonly labels = new Map<number, Label>();
  private readonly stacks = new Map<number, Stack>();
  private readonly cards = new Map<number, Card>();
  private readonly comments = new Map<number, Comment>();
  private nextId = 1;
  private clock = 0;
  private readonly beforeRequest?: (req: DeckRequest) => void | Promise<void>;
  private readonly routes: [DeckRequest['api'], DeckRequest['method'], RegExp, Handler][];

  constructor(options: MemoryDeckOptions = {}) {
    this.user = options.user ?? { uid: 'demo', displayName: 'You' };
    this.users.set(this.user.uid, this.user.displayName);
    this.now = options.now ?? (() => new Date());
    this.beforeRequest = options.beforeRequest;
    this.network = options.network;
    const n = '(\\d+)';
    const card = `^/boards/${n}/stacks/${n}/cards/${n}`;
    const ocs = '^/apps/deck/api/v1.0';
    this.routes = [
      ['rest', 'GET', /^\/boards(?:\?(.*))?$/, (_p, _b, q) => this.listBoards(q.get('details') === 'true')],
      ['rest', 'POST', /^\/boards$/, (_p, b) => this.createBoard(b)],
      ['rest', 'GET', new RegExp(`^/boards/${n}$`), ([b]) => this.boardJson(this.liveBoard(b), true)],
      ['rest', 'PUT', new RegExp(`^/boards/${n}$`), ([b], body) => this.updateBoard(b, body)],
      ['rest', 'DELETE', new RegExp(`^/boards/${n}$`), ([b]) => this.deleteBoard(b)],
      ['rest', 'GET', new RegExp(`^/boards/${n}/stacks$`), ([b]) => this.listStacks(b)],
      ['rest', 'GET', new RegExp(`^/boards/${n}/stacks/archived$`), ([b]) => this.listArchived(b)],
      ['rest', 'POST', new RegExp(`^/boards/${n}/stacks$`), ([b], body) => this.createStack(b, body)],
      ['rest', 'GET', new RegExp(`^/boards/${n}/stacks/${n}$`), ([b, s]) => this.stackJson(this.liveStack(b, s))],
      ['rest', 'PUT', new RegExp(`^/boards/${n}/stacks/${n}$`), ([b, s], body) => this.updateStack(b, s, body)],
      ['rest', 'DELETE', new RegExp(`^/boards/${n}/stacks/${n}$`), ([b, s]) => this.deleteStack(b, s)],
      ['rest', 'POST', new RegExp(`^/boards/${n}/labels$`), ([b], body) => this.createLabel(b, body)],
      ['rest', 'GET', new RegExp(`^/boards/${n}/labels/${n}$`), ([b, l]) => this.labelJson(this.boardLabel(b, l), null)],
      ['rest', 'PUT', new RegExp(`^/boards/${n}/labels/${n}$`), ([b, l], body) => this.updateLabel(b, l, body)],
      ['rest', 'DELETE', new RegExp(`^/boards/${n}/labels/${n}$`), ([b, l]) => this.deleteLabel(b, l)],
      ['rest', 'POST', new RegExp(`^/boards/${n}/stacks/${n}/cards$`), ([b, s], body) => this.createCard(b, s, body)],
      ['rest', 'GET', new RegExp(`${card}$`), ([, , c]) => this.cardJson(this.anyCard(c))],
      ['rest', 'PUT', new RegExp(`${card}$`), ([b, s, c], body) => this.updateCard(b, s, c, body)],
      ['rest', 'DELETE', new RegExp(`${card}$`), ([, , c]) => this.deleteCard(c)],
      ['rest', 'PUT', new RegExp(`${card}/archive$`), ([, , c]) => this.setArchived(c, true)],
      ['rest', 'PUT', new RegExp(`${card}/unarchive$`), ([, , c]) => this.setArchived(c, false)],
      ['rest', 'PUT', new RegExp(`${card}/assignLabel$`), ([, , c], body) => this.assignLabel(c, body)],
      ['rest', 'PUT', new RegExp(`${card}/removeLabel$`), ([, , c], body) => this.removeLabel(c, body)],
      // REST reorder: the URL stack is the target, a body stackId is ignored (E.4).
      ['rest', 'PUT', new RegExp(`${card}/reorder$`), ([, s, c], body) => this.reorder(c, s, requireInt(body, 'order'))],
      ['ocs', 'PUT', new RegExp(`${ocs}/cards/${n}/reorder$`), ([c], body) =>
        this.reorder(c, requireInt(body, 'stackId'), requireInt(body, 'order'))],
      ['ocs', 'GET', new RegExp(`${ocs}/cards/${n}/comments(?:\\?(.*))?$`), ([c], _b, q) => this.listComments(c, q)],
      ['ocs', 'POST', new RegExp(`${ocs}/cards/${n}/comments$`), ([c], body) => this.createComment(c, body)],
      ['ocs', 'PUT', new RegExp(`${ocs}/cards/${n}/comments/${n}$`), ([c, id], body) => this.updateComment(c, id, body)],
      ['ocs', 'DELETE', new RegExp(`${ocs}/cards/${n}/comments/${n}$`), ([c, id]) => this.deleteComment(c, id)],
      ['ocs', 'GET', /^\/cloud\/user$/, () => ({ id: this.user.uid, displayname: this.user.displayName })],
    ];
  }

  // -- transport -------------------------------------------------------------------------------

  readonly transport: DeckTransport = async (req) => {
    const log = () => this.calls.push(`${req.method} ${req.api === 'ocs' ? 'ocs:' : ''}${req.path}`);
    try {
      if (this.network && !this.network.online) throw new TypeError('Network request failed');
      await (this.beforeRequest?.(req) ?? Promise.resolve());
    } catch (error) {
      log();
      throw error;
    }
    log();
    return this.serve(req);
  };

  /**
   * Serves a request at once, as the transport does: also one made by another client (the Deck
   * web UI, the demo's seeded conflicts), which neither the network switch nor `beforeRequest` stop and
   * `calls` doesn't log. Throws the server's errors.
   */
  serve(req: DeckRequest): unknown {
    const [path, search = ''] = req.path.split('?');
    for (const [api, method, pattern, handler] of this.routes) {
      if (api !== req.api || method !== req.method) continue;
      const m = pattern.exec(req.path);
      if (!m) continue;
      const params = m.slice(1).filter((v) => v !== undefined && /^\d+$/.test(v)).map(Number);
      const body = (req.body ?? {}) as Body;
      const answer = clone(handler(params, typeof body === 'object' && body !== null ? body : {}, new URLSearchParams(search)));
      if (req.method !== 'GET') this.changed?.();
      return answer;
    }
    throw new HttpError(`No such route (HTTP 404): ${req.method} ${path}`, 404);
  }

  // -- seeding and inspection (no request) -----------------------------------------------------

  /** Seeding takes optional explicit ids (stable ids for the demo's UI tests). */
  addBoard(input: {
    id?: number; title: string; color: string; labels?: { id?: number; title: string; color: string }[]; archived?: boolean;
    /** False for a board shared without MANAGE (default true); its owner is then someone else, as on a real server. */
    canManage?: boolean;
    /** False for a board shared read-only (default true). */
    canEdit?: boolean;
  }): number {
    const board: Board = {
      id: this.id(input.id), title: input.title, color: input.color, archived: !!input.archived, deletedAt: 0,
      lastModified: this.tick(), owner: (input.canManage ?? true) ? this.user.uid : 'someone-else', canManage: input.canManage ?? true,
      canEdit: input.canEdit ?? true,
    };
    this.boards.set(board.id, board);
    for (const l of input.labels ?? DEFAULT_LABELS.map(([title, color]) => ({ id: undefined, title, color }))) {
      const label: Label = { id: this.id(l.id), boardId: board.id, title: l.title, color: l.color, lastModified: 0 };
      this.labels.set(label.id, label);
    }
    return board.id;
  }

  addStack(boardId: number, input: { id?: number; title: string; order: number; isDoneColumn?: boolean }): number {
    const stack: Stack = {
      id: this.id(input.id), boardId, title: input.title, order: input.order, deletedAt: 0, lastModified: this.tick(),
      isDoneColumn: !!input.isDoneColumn,
    };
    this.stacks.set(stack.id, stack);
    return stack.id;
  }

  /** Dates in Deck's stored form, e.g. "2026-03-01T09:00:00+00:00". `order` defaults to the end. */
  addCard(stackId: number, input: {
    id?: number; title: string; description?: string; order?: number; duedate?: string | null; startdate?: string | null;
    done?: string | null; archived?: boolean; labelIds?: number[]; owner?: string; attachments?: number; assigned?: string[];
  }): number {
    const siblings = [...this.cards.values()].filter((c) => c.stackId === stackId);
    const at = this.tick();
    const card: Card = {
      id: this.id(input.id), stackId, title: input.title, description: input.description ?? '', type: 'plain',
      order: input.order ?? (siblings.length ? Math.max(...siblings.map((c) => c.order)) + 1 : 0),
      duedate: storeDate(input.duedate), startdate: storeDate(input.startdate), done: storeDate(input.done),
      archived: !!input.archived, deletedAt: 0, lastModified: at, createdAt: at, owner: input.owner ?? this.user.uid,
      labelIds: [...(input.labelIds ?? [])], attachments: input.attachments ?? 0, assigned: [...(input.assigned ?? [])],
    };
    this.cards.set(card.id, card);
    return card.id;
  }

  /** A comment by anyone (default: the signed-in user). `created` is an ISO instant. */
  addComment(cardId: number, input: {
    id?: number; message: string; actorId?: string; actorDisplayName?: string; created?: string; parentId?: number;
  }): number {
    const actorId = input.actorId ?? this.user.uid;
    if (input.actorDisplayName) this.users.set(actorId, input.actorDisplayName);
    const comment: Comment = {
      id: this.id(input.id), cardId, message: input.message, actorId, parentId: input.parentId ?? 0,
      created: storeDate(input.created) ?? this.nowIso(),
    };
    this.comments.set(comment.id, comment);
    return comment.id;
  }

  board(id: number): (Board & { labels: Label[] }) | undefined {
    const board = this.boards.get(id);
    return board && clone({ ...board, labels: this.boardLabels(id) });
  }

  /** The board's share changed (e.g. its owner took away edit or manage rights). */
  setRights(boardId: number, rights: { canEdit?: boolean; canManage?: boolean }): void {
    const board = this.boards.get(boardId);
    if (!board) throw new Error(`No board ${boardId}`);
    Object.assign(board, rights);
    this.changed?.();
  }

  /** Someone else gets the board shared (`type`: 0 a user, 1 a group, 7 a team). */
  share(boardId: number, participant: string, type = 0): void {
    const board = this.boards.get(boardId);
    if (!board) throw new Error(`No board ${boardId}`);
    if (!board.shares?.some((s) => s.type === type && s.participant === participant)) board.shares = [...(board.shares ?? []), { type, participant }];
    this.changed?.();
  }

  card(id: number): (Card & { boardId: number }) | undefined {
    const card = this.cards.get(id);
    return card && clone({ ...card, boardId: this.stacks.get(card.stackId)?.boardId ?? 0 });
  }

  /** An edit made by another client (e.g. the Deck web UI). */
  tamper(cardId: number, patch: Partial<Pick<Card, 'title' | 'description' | 'duedate' | 'done' | 'order' | 'startdate' | 'attachments' | 'assigned'>>): void {
    const card = this.cards.get(cardId);
    if (!card) throw new Error(`No card ${cardId}`);
    Object.assign(card, patch, { lastModified: this.tick() });
    this.changed?.();
  }

  /**
   * Another client adds what Forgor doesn't show to the board: an archived card with a comment and an
   * attachment, and an attachment, a person and a start date on its first card. It is shared too.
   */
  addUnseen(boardId: number): void {
    const stack = this.listStacks(boardId)[0];
    if (!stack) return;
    const archived = this.addCard(stack.id, { title: 'Old draft', archived: true, attachments: 1 });
    this.addComment(archived, { message: 'Kept for later.', actorId: 'alex', actorDisplayName: 'Alex Example' });
    this.share(boardId, 'alex');
    const card = [...this.cards.values()].find((c) => this.stacks.get(c.stackId)?.boardId === boardId && !c.archived && !c.deletedAt);
    if (card) {
      Object.assign(card, {
        attachments: (card.attachments ?? 0) + 1, assigned: [...new Set([...(card.assigned ?? []), 'alex'])],
        startdate: card.startdate ?? this.nowIso(), lastModified: this.tick(),
      });
    }
    this.touchBoard(boardId);
    this.changed?.();
  }

  /** The whole state as plain JSON, for `restore`. */
  snapshot(): DeckServerState {
    return clone({
      users: [...this.users], boards: [...this.boards.values()], labels: [...this.labels.values()],
      stacks: [...this.stacks.values()], cards: [...this.cards.values()], comments: [...this.comments.values()],
      nextId: this.nextId, clock: this.clock,
    });
  }

  /** Replaces the state with a `snapshot`'s: ids, the id counter and the clock carry on. Throws on a state of another shape, changing nothing. */
  restore(state: DeckServerState): void {
    const rows = (v: unknown) => Array.isArray(v) && v.every((row) => typeof row === 'object' && row !== null && Number.isInteger((row as { id?: unknown }).id));
    const ok = typeof state === 'object' && state !== null && Array.isArray(state.users) &&
      state.users.every((u) => Array.isArray(u) && typeof u[0] === 'string' && typeof u[1] === 'string') &&
      rows(state.boards) && rows(state.labels) && rows(state.stacks) && rows(state.cards) && rows(state.comments) &&
      Number.isInteger(state.nextId) && Number.isFinite(state.clock);
    if (!ok) throw new TypeError('Not a Deck server state');
    const copy = clone(state);
    const fill = <T extends { id: number }>(map: Map<number, T>, items: T[]) => {
      map.clear();
      for (const item of items) map.set(item.id, item);
    };
    this.users.clear();
    for (const [uid, name] of copy.users) this.users.set(uid, name);
    this.users.set(this.user.uid, this.users.get(this.user.uid) ?? this.user.displayName);
    fill(this.boards, copy.boards);
    fill(this.labels, copy.labels);
    fill(this.stacks, copy.stacks);
    fill(this.cards, copy.cards);
    fill(this.comments, copy.comments);
    this.nextId = copy.nextId;
    this.clock = copy.clock;
  }

  // -- helpers ---------------------------------------------------------------------------------

  private id(explicit?: number): number {
    if (explicit === undefined) return this.nextId++;
    this.nextId = Math.max(this.nextId, explicit + 1);
    return explicit;
  }

  private tick(): number {
    this.clock = Math.max(this.clock + 1, Math.floor(this.now().getTime() / 1000));
    return this.clock;
  }

  private nowIso(): string {
    return `${this.now().toISOString().slice(0, 19)}+00:00`;
  }

  private etag(lastModified: number): string {
    return `${lastModified.toString(16).padStart(8, '0')}${'0'.repeat(24)}`;
  }

  private liveBoard(id: number): Board {
    const board = this.boards.get(id);
    if (!board || board.deletedAt) throw forbidden();
    return board;
  }

  private writableBoard(id: number): Board {
    const board = this.liveBoard(id);
    if (!board.canEdit) throw forbidden();
    if (board.archived) throw notAllowed();
    return board;
  }

  /** Labels and stacks need MANAGE (403 without it, like Deck's permission check). */
  private managedBoard(id: number): Board {
    if (!this.liveBoard(id).canManage) throw forbidden();
    return this.writableBoard(id);
  }

  private liveStack(boardId: number, stackId: number): Stack {
    const stack = this.stacks.get(stackId);
    if (!stack || stack.deletedAt || stack.boardId !== boardId) throw forbidden();
    this.liveBoard(boardId);
    return stack;
  }

  /** Card routes check the card (and its board), not the board/stack in the URL. */
  private anyCard(id: number): Card {
    const card = this.cards.get(id);
    if (!card) throw forbidden();
    this.liveBoard(this.stacks.get(card.stackId)!.boardId);
    return card;
  }

  private writableCard(id: number): Card {
    const card = this.anyCard(id);
    this.writableBoard(this.boardIdOf(card));
    return card;
  }

  private boardIdOf(card: Card): number {
    return this.stacks.get(card.stackId)!.boardId;
  }

  private boardLabels(boardId: number): Label[] {
    return [...this.labels.values()].filter((l) => l.boardId === boardId);
  }

  private boardLabel(boardId: number, labelId: number): Label {
    this.liveBoard(boardId);
    const label = this.labels.get(labelId);
    if (!label || label.boardId !== boardId) throw forbidden();
    return label;
  }

  private touchBoard(boardId: number) {
    const board = this.boards.get(boardId);
    if (board) board.lastModified = this.tick();
  }

  private stackCards(stackId: number): Card[] {
    return [...this.cards.values()]
      .filter((c) => c.stackId === stackId && !c.archived && !c.deletedAt)
      .sort((a, b) => a.order - b.order || a.id - b.id);
  }

  // -- JSON shapes (Deck 1.19.3) -----------------------------------------------------------------

  private labelJson(label: Label, cardId: number | null): RawLabel {
    return {
      id: label.id, title: label.title, color: label.color, boardId: label.boardId, cardId,
      lastModified: label.lastModified, ETag: this.etag(label.lastModified),
    };
  }

  private ownerJson(uid: string) {
    return { primaryKey: uid, uid, displayname: this.users.get(uid) ?? uid, type: 0 };
  }

  private aclJson(board: Board) {
    return (board.shares ?? []).map(({ type, participant }, i) => ({
      id: board.id * 100 + i, boardId: board.id, type, participant: { ...this.ownerJson(participant), type },
      permissionEdit: true, permissionShare: false, permissionManage: false, owner: false,
    }));
  }

  private boardJson(board: Board, details: boolean): RawBoard & Record<string, unknown> {
    const json: RawBoard & Record<string, unknown> = {
      id: board.id, title: board.title, owner: this.ownerJson(board.owner), color: board.color,
      archived: board.archived, acl: this.aclJson(board), permissions: {
        PERMISSION_READ: true, PERMISSION_EDIT: board.canEdit, PERMISSION_MANAGE: board.canManage, PERMISSION_SHARE: board.canManage,
      }, users: [], shared: board.canManage ? 0 : 1, deletedAt: board.deletedAt, lastModified: board.lastModified,
      ETag: this.etag(board.lastModified),
    };
    if (details) json.labels = this.boardLabels(board.id).map((l) => this.labelJson(l, null));
    return json;
  }

  private cardJson(card: Card, enriched = true): RawCard & Record<string, unknown> {
    const json: RawCard & Record<string, unknown> = {
      id: card.id, title: card.title, description: card.description, stackId: card.stackId, type: card.type,
      lastModified: card.lastModified, lastEditor: null, createdAt: card.createdAt,
      owner: enriched ? this.ownerJson(card.owner) : card.owner,
      order: card.order, archived: card.archived, done: card.done, duedate: card.duedate, startdate: card.startdate,
      deletedAt: card.deletedAt, commentsUnread: 0,
      commentsCount: [...this.comments.values()].filter((c) => c.cardId === card.id).length,
      ETag: this.etag(card.lastModified),
    };
    if (enriched) {
      json.labels = card.labelIds.map((id) => this.labels.get(id)).filter((l): l is Label => !!l)
        .map((l) => this.labelJson(l, card.id));
      json.assignedUsers = (card.assigned ?? []).map((uid, i) => ({ id: card.id * 100 + i, participant: this.ownerJson(uid), cardId: card.id, type: 0 }));
      json.attachments = null; // only one card's own GET lists them
      json.attachmentCount = card.attachments ?? 0;
    }
    return json;
  }

  private stackJson(stack: Stack): RawStack & Record<string, unknown> {
    const json: RawStack & Record<string, unknown> = {
      id: stack.id, title: stack.title, boardId: stack.boardId, deletedAt: stack.deletedAt,
      lastModified: stack.lastModified, order: stack.order, isDoneColumn: stack.isDoneColumn,
      ETag: this.etag(stack.lastModified),
    };
    const cards = this.stackCards(stack.id);
    if (cards.length > 0) json.cards = cards.map((c) => this.cardJson(c));
    return json;
  }

  private commentJson(comment: Comment, withReply = true): RawComment & Record<string, unknown> {
    const json: RawComment & Record<string, unknown> = {
      id: comment.id, objectId: comment.cardId, message: comment.message, actorId: comment.actorId,
      actorType: 'users', actorDisplayName: this.users.get(comment.actorId) ?? comment.actorId,
      creationDateTime: comment.created, mentions: [],
    };
    const parent = comment.parentId ? this.comments.get(comment.parentId) : undefined;
    if (withReply && parent) json.replyTo = this.commentJson(parent, false);
    return json;
  }

  // -- boards ----------------------------------------------------------------------------------

  private listBoards(details: boolean) {
    return [...this.boards.values()].filter((b) => !b.deletedAt).map((b) => this.boardJson(b, details));
  }

  private createBoard(body: Body) {
    const title = requireString(body, 'title', 100);
    const color = requireString(body, 'color', 6);
    return this.boardJson(this.boards.get(this.addBoard({ title, color }))!, true);
  }

  private updateBoard(id: number, body: Body) {
    const board = this.liveBoard(id);
    if (!board.canManage) throw forbidden();
    board.title = requireString(body, 'title', 100);
    board.color = requireString(body, 'color', 6);
    board.archived = body.archived === true; // omitted means false (A.1)
    board.lastModified = this.tick();
    return this.boardJson(board, true);
  }

  private deleteBoard(id: number) {
    const board = this.boards.get(id);
    if (!board || !board.canManage) throw forbidden();
    if (board.deletedAt) throw bad();
    board.deletedAt = Math.floor(this.now().getTime() / 1000);
    return this.boardJson(board, true);
  }

  // -- stacks ----------------------------------------------------------------------------------

  private listStacks(boardId: number) {
    this.liveBoard(boardId);
    return [...this.stacks.values()]
      .filter((s) => s.boardId === boardId && !s.deletedAt)
      .sort((a, b) => a.order - b.order || a.id - b.id)
      .map((s) => this.stackJson(s));
  }

  /** The stacks with their archived cards only, not enriched but for their labels and attachment counts. */
  private listArchived(boardId: number) {
    return this.listStacks(boardId).map((stack) => ({
      ...stack,
      cards: [...this.cards.values()].filter((c) => c.stackId === stack.id && c.archived && !c.deletedAt)
        .map((c) => ({ ...this.cardJson(c), assignedUsers: null, commentsCount: null })),
    }));
  }

  private createStack(boardId: number, body: Body) {
    this.managedBoard(boardId);
    const id = this.addStack(boardId, { title: requireString(body, 'title', 100), order: requireInt(body, 'order') });
    this.touchBoard(boardId);
    return this.stackJson(this.stacks.get(id)!);
  }

  private updateStack(boardId: number, stackId: number, body: Body) {
    this.managedBoard(boardId);
    const stack = this.stacks.get(stackId);
    if (!stack || stack.boardId !== boardId) throw forbidden();
    stack.title = requireString(body, 'title', 100);
    stack.order = requireInt(body, 'order');
    stack.deletedAt = 0;
    stack.lastModified = this.tick();
    this.touchBoard(boardId);
    return this.stackJson(stack);
  }

  private deleteStack(boardId: number, stackId: number) {
    this.managedBoard(boardId);
    const stack = this.liveStack(boardId, stackId);
    stack.deletedAt = Math.floor(this.now().getTime() / 1000);
    stack.lastModified = this.tick();
    this.touchBoard(boardId);
    return this.stackJson(stack);
  }

  // -- labels ----------------------------------------------------------------------------------

  private labelInput(boardId: number, body: Body, exceptId?: number) {
    const title = requireString(body, 'title', 100);
    const color = requireString(body, 'color', 6);
    if (!/^[0-9a-f]{6}$/i.test(color)) throw bad();
    if (this.boardLabels(boardId).some((l) => l.title === title && l.id !== exceptId)) throw bad();
    return { title, color };
  }

  private createLabel(boardId: number, body: Body) {
    this.managedBoard(boardId);
    const label: Label = { id: this.id(), boardId, ...this.labelInput(boardId, body), lastModified: this.tick() };
    this.labels.set(label.id, label);
    this.touchBoard(boardId);
    return this.labelJson(label, null);
  }

  private updateLabel(boardId: number, labelId: number, body: Body) {
    this.managedBoard(boardId);
    const label = this.boardLabel(boardId, labelId);
    Object.assign(label, this.labelInput(boardId, body, labelId), { lastModified: this.tick() });
    this.touchBoard(boardId);
    return this.labelJson(label, null);
  }

  private deleteLabel(boardId: number, labelId: number) {
    this.managedBoard(boardId);
    const label = this.boardLabel(boardId, labelId);
    this.labels.delete(labelId);
    for (const card of this.cards.values()) card.labelIds = card.labelIds.filter((id) => id !== labelId);
    this.touchBoard(boardId);
    return this.labelJson(label, null);
  }

  private assignLabel(cardId: number, body: Body) {
    const card = this.writableCard(cardId);
    const label = this.labels.get(requireInt(body, 'labelId'));
    if (!label || label.boardId !== this.boardIdOf(card)) throw notAllowed('Label does not exist');
    card.labelIds.push(label.id); // not guarded: a second assign duplicates (E.6)
    card.lastModified = this.tick();
    this.touchBoard(label.boardId);
    return null;
  }

  private removeLabel(cardId: number, body: Body) {
    const card = this.writableCard(cardId);
    const labelId = requireInt(body, 'labelId');
    card.labelIds = card.labelIds.filter((id) => id !== labelId);
    card.lastModified = this.tick();
    this.touchBoard(this.boardIdOf(card));
    return null;
  }

  // -- cards -----------------------------------------------------------------------------------

  private createCard(boardId: number, stackId: number, body: Body) {
    this.writableBoard(boardId);
    this.liveStack(boardId, stackId);
    const title = requireString(body, 'title', 255);
    const labelIds = Array.isArray(body.labels) ? body.labels.filter((id): id is number => typeof id === 'number') : [];
    const id = this.addCard(stackId, {
      title,
      description: typeof body.description === 'string' ? body.description : '',
      order: typeof body.order === 'number' ? body.order : 999,
      duedate: storeDate(body.duedate),
      labelIds,
    });
    this.touchBoard(boardId);
    return this.cardJson(this.cards.get(id)!);
  }

  /** Full overwrite (E.3). The URL stack becomes the card's stack (A.4.3). */
  private updateCard(boardId: number, stackId: number, cardId: number, body: Body) {
    const card = this.writableCard(cardId);
    const target = this.liveStack(boardId, stackId);
    if (target.boardId !== this.boardIdOf(card)) throw notAllowed('Operation not allowed');
    const title = requireString(body, 'title', 255);
    const type = requireString(body, 'type', 50);
    requireString(body, 'owner', 64);
    if (body.archived === true && card.archived) throw notAllowed('This card is archived.');
    Object.assign(card, {
      title,
      type,
      stackId,
      description: typeof body.description === 'string' ? body.description : '',
      order: typeof body.order === 'number' ? body.order : 0,
      duedate: storeDate(body.duedate),
      startdate: storeDate(body.startdate),
      done: 'done' in body ? storeDate(body.done) : null,
      archived: typeof body.archived === 'boolean' ? body.archived : card.archived,
      deletedAt: 0,
      lastModified: this.tick(),
    });
    this.touchBoard(boardId);
    return this.cardJson(card, false);
  }

  private setArchived(cardId: number, archived: boolean) {
    const card = this.writableCard(cardId);
    card.archived = archived;
    card.lastModified = this.tick();
    this.touchBoard(this.boardIdOf(card));
    return this.cardJson(card);
  }

  private deleteCard(cardId: number) {
    const card = this.writableCard(cardId);
    card.deletedAt = Math.floor(this.now().getTime() / 1000);
    card.lastModified = this.tick();
    this.touchBoard(this.boardIdOf(card));
    return this.cardJson(card);
  }

  private reorder(cardId: number, stackId: number, order: number) {
    const card = this.writableCard(cardId);
    if (card.archived) throw notAllowed('This card is archived.');
    const boardId = this.boardIdOf(card);
    const target = this.liveStack(boardId, stackId);
    const from = this.stacks.get(card.stackId)!;
    if (from.id !== target.id) {
      if (target.isDoneColumn) card.done = this.nowIso();
      else if (from.isDoneColumn) card.done = null;
    }
    card.stackId = target.id;
    const cards = this.stackCards(target.id);
    const values = reorderValues(cards, card.id, order);
    for (const c of cards) {
      c.order = values.get(c.id) ?? c.order;
      c.lastModified = this.tick();
    }
    this.touchBoard(boardId);
    return this.stackCards(target.id).map((c) => this.cardJson(c, false));
  }

  // -- comments --------------------------------------------------------------------------------

  private listComments(cardId: number, query: URLSearchParams) {
    this.anyCard(cardId);
    const limit = Math.min(200, Math.max(1, Number(query.get('limit') ?? 20) || 20));
    const offset = Math.max(0, Number(query.get('offset') ?? 0) || 0);
    return [...this.comments.values()]
      .filter((c) => c.cardId === cardId)
      .sort((a, b) => b.id - a.id)
      .slice(offset, offset + limit)
      .map((c) => this.commentJson(c));
  }

  private createComment(cardId: number, body: Body) {
    this.anyCard(cardId);
    const message = requireString(body, 'message', 1000);
    const parentId = typeof body.parentId === 'number' ? body.parentId : 0;
    if (parentId && this.comments.get(parentId)?.cardId !== cardId) throw bad();
    const id = this.addComment(cardId, { message, parentId });
    return this.commentJson(this.comments.get(id)!);
  }

  private authoredComment(cardId: number, commentId: number): Comment {
    this.anyCard(cardId);
    const comment = this.comments.get(commentId);
    if (!comment || comment.cardId !== cardId) throw deckHttpError(404);
    if (comment.actorId !== this.user.uid) throw forbidden();
    return comment;
  }

  private updateComment(cardId: number, commentId: number, body: Body) {
    const comment = this.authoredComment(cardId, commentId);
    comment.message = requireString(body, 'message', 1000);
    return this.commentJson(comment);
  }

  private deleteComment(cardId: number, commentId: number) {
    this.authoredComment(cardId, commentId);
    this.comments.delete(commentId);
    return [];
  }
}
