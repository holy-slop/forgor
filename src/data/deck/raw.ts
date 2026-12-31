/**
 * Deck's wire shapes (Deck 1.19.3, R3 A.1-A.5) and their mapping to the app's types.
 * Write responses are not always enriched (owner as a plain uid, no labels), so the mappers take
 * fallbacks from the card that was read before the write.
 */
import { HttpError } from '../errors';
import { fromDeckDate, toDeckDate, toUtcInstant } from './dates';
import { byOrder } from './order';
import type { CardPutBody, DeckBoard, DeckCard, DeckComment, DeckLabel, DeckStack } from './types';

export interface RawLabel {
  id: number;
  title: string;
  color: string;
  boardId?: number;
  cardId?: number | null;
  lastModified?: number;
  ETag?: string;
}

/** Someone assigned to a card, or a board is shared with. `type`: 0 a user, 1 a group, 6 a user of another server, 7 a team. */
export interface RawParticipant {
  id?: number;
  participant?: { uid?: string; primaryKey?: string } | string | null;
  type?: number;
}

export interface RawCard {
  assignedUsers?: RawParticipant[] | null;
  /** Files on the card, of every kind; the stack listings always count them. */
  attachmentCount?: number | null;
  id: number;
  title: string;
  description?: string | null;
  type?: string;
  stackId?: number;
  order?: number;
  duedate?: string | null;
  startdate?: string | null;
  done?: string | null;
  archived?: boolean;
  deletedAt?: number;
  labels?: RawLabel[] | null;
  owner?: { uid: string; displayname?: string } | string | null;
  lastModified: number;
  commentsCount?: number;
  ETag?: string;
}

export interface RawStack {
  id: number;
  title: string;
  boardId?: number;
  order?: number;
  deletedAt?: number;
  isDoneColumn?: boolean;
  lastModified?: number;
  cards?: RawCard[] | null;
}

export interface RawBoard {
  id: number;
  title: string;
  color?: string;
  archived?: boolean;
  deletedAt?: number;
  labels?: RawLabel[] | null;
  lastModified?: number;
  owner?: RawParticipant['participant'];
  /** Who the board is shared with; every board answer lists them. */
  acl?: RawParticipant[] | null;
  /** The user's rights on the board; PHP sends an empty array (`[]`) when it has none to list. */
  permissions?: Partial<Record<'PERMISSION_READ' | 'PERMISSION_EDIT' | 'PERMISSION_MANAGE' | 'PERMISSION_SHARE', boolean>> | unknown[];
}

export interface RawComment {
  id: number;
  objectId?: number | string;
  message: string;
  actorId: string;
  actorType?: string;
  actorDisplayName?: string;
  creationDateTime: string;
}

/** Card fields an edit can change. Dates use the model's format; done is an instant. */
export interface CardPatch {
  title?: string;
  description?: string;
  duedate?: string | null;
  done?: string | null;
}

export function mapLabel(raw: RawLabel): DeckLabel {
  return { id: raw.id, title: raw.title, color: raw.color ?? '' };
}

/** A label assigned twice (Deck allows it, E.6) is shown once. */
function mapLabels(raw: readonly RawLabel[]): DeckLabel[] {
  const seen = new Set<number>();
  return raw.filter((l) => !seen.has(l.id) && seen.add(l.id)).map(mapLabel);
}

function ownerUid(raw: Pick<RawCard, 'owner'>): string {
  if (typeof raw.owner === 'string') return raw.owner;
  return raw.owner?.uid ?? '';
}

interface CardFallback {
  stackId?: number;
  labels?: DeckLabel[];
  commentsCount?: number;
}

export function mapCard(raw: RawCard, fallback: CardFallback = {}): DeckCard {
  const card: DeckCard = {
    id: raw.id,
    title: raw.title,
    description: raw.description ?? '',
    stackId: raw.stackId ?? fallback.stackId ?? 0,
    order: raw.order ?? 0,
    duedate: fromDeckDate(raw.duedate),
    done: toUtcInstant(raw.done),
    archived: !!raw.archived,
    labels: Array.isArray(raw.labels) ? mapLabels(raw.labels) : (fallback.labels ?? []),
    commentsCount: raw.commentsCount ?? fallback.commentsCount ?? 0,
    lastModified: raw.lastModified,
    ownerUid: ownerUid(raw),
  };
  if (raw.ETag !== undefined) card.etag = raw.ETag;
  return card;
}

export function mapStack(raw: RawStack): DeckStack {
  const stack: DeckStack = {
    id: raw.id,
    title: raw.title,
    order: raw.order ?? 0,
    cards: (raw.cards ?? [])
      .filter((c) => !c.archived && !c.deletedAt)
      .map((c) => mapCard(c, { stackId: raw.id }))
      .sort(byOrder),
  };
  if (raw.isDoneColumn !== undefined) stack.isDoneColumn = raw.isDoneColumn;
  if (raw.lastModified !== undefined) stack.lastModified = raw.lastModified;
  return stack;
}

const unknown = () => new HttpError('Unexpected response from the board server', 502);

const nameOf = (who: RawParticipant['participant']) => (typeof who === 'string' ? who : who?.uid ?? who?.primaryKey);
/** `<type>:<who>`: a user and a group can have the same name. One Deck doesn't name goes by its entry. */
const participantKey = (p: RawParticipant, i: number) => `${p.type ?? 0}:${nameOf(p.participant) ?? `#${p.id ?? i}`}`;

/** Whether the board, as answered, is shared at all. Throws when it doesn't say. */
export function isShared(board: unknown): boolean {
  const acl = (board as RawBoard | null)?.acl;
  if (!Array.isArray(acl)) throw unknown();
  return acl.length > 0;
}

/**
 * Who else loses the board when it is deleted, a key for each (`share:<type>:<who>`): who it is shared
 * with, and its owner, without the user themself. Throws when that can't be told.
 */
export function boardShares(board: RawBoard, uid: string | undefined): string[] {
  const owner = nameOf(board.owner);
  if (!uid || !owner) throw unknown();
  const others = [`0:${owner}`, ...board.acl!.map(participantKey)].filter((key) => key !== `0:${uid}`);
  return [...new Set(others)].map((key) => `share:${key}`);
}

/**
 * What deleting the board deletes that Forgor doesn't show, one key for each thing (`losses.ts`): its
 * archived cards, the attachments of every card, and the assigned people and start dates of the
 * active ones (the archived listing leaves out the people). `active` and `archived` are the two
 * stack listings as answered. Throws when they don't say.
 */
export function boardLosses(active: unknown, archived: unknown): string[] {
  const cardsOf = (stacks: unknown): RawCard[] => {
    if (!Array.isArray(stacks)) throw unknown();
    return (stacks as RawStack[]).filter((s) => !s.deletedAt).flatMap((s) => {
      if (s.cards !== undefined && s.cards !== null && !Array.isArray(s.cards)) throw unknown();
      return (s.cards ?? []).filter((c) => !c.deletedAt);
    });
  };
  const keys: string[] = [];
  const filesOf = (card: RawCard) => {
    if (typeof card.attachmentCount !== 'number') throw unknown();
    for (let i = 1; i <= card.attachmentCount; i++) keys.push(`attachment:${card.id}:${i}`);
  };
  const archivedCard = (card: RawCard) => {
    keys.push(`archived:${card.id}`);
    filesOf(card);
  };
  cardsOf(archived).forEach(archivedCard);
  for (const card of cardsOf(active)) {
    if (card.archived) {
      archivedCard(card);
      continue;
    }
    filesOf(card);
    if (!Array.isArray(card.assignedUsers)) throw unknown();
    card.assignedUsers.forEach((p, i) => keys.push(`person:${card.id}:${participantKey(p, i)}`));
    if (card.startdate) keys.push(`start:${card.id}`);
  }
  return [...new Set(keys)];
}

/** Live stacks in board order, each with its active cards in card order. */
export function mapStacks(raw: readonly RawStack[]): DeckStack[] {
  return raw.filter((s) => !s.deletedAt).map(mapStack).sort(byOrder);
}

export function mapBoard(raw: RawBoard, fallbackLabels: DeckLabel[] = []): DeckBoard {
  const board: DeckBoard = {
    id: raw.id,
    title: raw.title,
    color: raw.color ?? '',
    archived: !!raw.archived,
    labels: Array.isArray(raw.labels) ? raw.labels.map(mapLabel) : fallbackLabels,
    canManage: canManage(raw.permissions),
  };
  if (!canEdit(raw.permissions)) board.canEdit = false;
  if (raw.lastModified !== undefined) board.lastModified = raw.lastModified;
  return board;
}

/**
 * PERMISSION_MANAGE when the board lists it. Deck sends `permissions` on every board it lists
 * (A.1, [live]); a board without the flag counts as manageable, so an unexpected shape keeps the
 * old behaviour (the server still refuses, visibly) instead of silently skipping the board.
 */
function canManage(permissions: RawBoard['permissions']): boolean {
  if (!permissions || Array.isArray(permissions) || typeof permissions.PERMISSION_MANAGE !== 'boolean') return true;
  return permissions.PERMISSION_MANAGE;
}

/** PERMISSION_EDIT, read like `canManage`: only an explicit false makes a board read-only. */
function canEdit(permissions: RawBoard['permissions']): boolean {
  return !permissions || Array.isArray(permissions) || permissions.PERMISSION_EDIT !== false;
}

/** `ownUid`: the signed-in user's id, when known, to mark the comments they may edit. */
export function mapComment(raw: RawComment, ownUid?: string): DeckComment {
  const comment: DeckComment = {
    id: raw.id,
    message: raw.message,
    authorId: raw.actorId,
    authorDisplayName: raw.actorDisplayName || raw.actorId,
    created: toUtcInstant(raw.creationDateTime) ?? raw.creationDateTime,
  };
  if (ownUid !== undefined) comment.isOwn = (raw.actorType ?? 'users') === 'users' && raw.actorId === ownUid;
  return comment;
}

/**
 * The full PUT body for a card: the freshly read card with the patch applied. Deck 1.19.3 wipes
 * description, order, duedate, startdate and done when they are missing (E.3), so all of them are
 * always sent, in UTC with Z. `archived` is left out on purpose: omitted it stays unchanged, while
 * sending `true` for an archived card is refused (500); archiving has its own endpoints.
 */
export function buildCardPutBody(fresh: RawCard, patch: CardPatch = {}): CardPutBody {
  return patchCardPutBody({
    title: fresh.title,
    type: fresh.type ?? 'plain',
    owner: ownerUid(fresh),
    description: fresh.description ?? '',
    order: fresh.order ?? 0,
    duedate: toUtcInstant(fresh.duedate),
    startdate: toUtcInstant(fresh.startdate),
    done: toUtcInstant(fresh.done),
  }, patch);
}

/** `body` with the patched fields replaced (a due in the model's format goes out as UTC with Z). */
export function patchCardPutBody(body: CardPutBody, patch: CardPatch): CardPutBody {
  const next = { ...body };
  if (patch.title !== undefined) next.title = patch.title;
  if (patch.description !== undefined) next.description = patch.description;
  if (patch.duedate !== undefined) next.duedate = patch.duedate === null ? null : toDeckDate(patch.duedate);
  if (patch.done !== undefined) next.done = toUtcInstant(patch.done);
  return next;
}
