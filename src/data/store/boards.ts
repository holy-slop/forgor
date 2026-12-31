import type { Card, Comment } from '../../model';
import { tagKey } from '../../model/tags';
import { nextOrder, reorderValues } from '../deck/order';
import { removeContainer, setLocation } from './location';
import type { Draft, Tx } from './types';

/** The card's drafts: only its comment composer keeps one. */
export const draftKeys = (cardId: string) => [`comment:${cardId}`];

function need<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`${what} not found`);
  return value;
}

/** A new board (its user may manage and edit it); with `backend`, a create for that backend's engine. */
export function createBoard(tx: Tx, input: { title: string; color: string }, backend?: string): string {
  const id = tx.newId();
  const board = { id, title: input.title, color: input.color, archived: false, canManage: true, canEdit: true };
  if (backend === undefined) tx.put('boards', id, board);
  else tx.putRow('boards', id, { data: board, sync: { backend } });
  return id;
}

/** The board's Location: a backend's id, or `null` for this device (`setLocation`). */
export function setBoardLocation(tx: Tx, id: string, backend: string | null, told?: readonly string[]): void {
  setLocation(tx, 'boards', id, backend, told);
}

export function updateBoard(tx: Tx, id: string, edit: { title?: string; color?: string; archived?: boolean }): void {
  const row = need(tx.get('boards', id), 'board');
  tx.put('boards', id, { ...row.data, ...edit });
}

function removeCardCascade(tx: Tx, cardId: string): void {
  for (const comment of tx.state().index.commentsByCard.get(cardId) ?? []) tx.remove('comments', comment.id);
  for (const key of draftKeys(cardId)) if (tx.get('drafts', key)) tx.remove('drafts', key);
  tx.remove('cards', cardId);
}

function removeColumnCards(tx: Tx, columnId: string): void {
  for (const [id, row] of tx.state().tables.cards) {
    if (row.data.columnId === columnId && tx.get('cards', id)) removeCardCascade(tx, id);
  }
}

export function deleteBoard(tx: Tx, id: string): void {
  need(tx.get('boards', id), 'board');
  const { tables } = tx.state();
  for (const [cardId, row] of tables.cards) if (row.data.boardId === id) removeCardCascade(tx, cardId);
  for (const [columnId, row] of tables.columns) if (row.data.boardId === id) tx.remove('columns', columnId);
  for (const [labelId, row] of tables.labels) if (row.data.boardId === id) tx.remove('labels', labelId);
  removeContainer(tx, 'boards', id);
}

export function createColumn(tx: Tx, boardId: string, title: string): string {
  const id = tx.newId();
  const order = nextOrder(tx.state().index.columnsByBoard.get(boardId) ?? []);
  tx.put('columns', id, { id, boardId, title, order });
  return id;
}

export function renameColumn(tx: Tx, id: string, title: string): void {
  const row = need(tx.get('columns', id), 'column');
  tx.put('columns', id, { ...row.data, title });
}

export function moveColumn(tx: Tx, id: string, toIndex: number): void {
  const column = need(tx.get('columns', id), 'column').data;
  const rest = (tx.state().index.columnsByBoard.get(column.boardId) ?? []).filter((c) => c.id !== id);
  const at = Math.max(0, Math.min(rest.length, toIndex));
  const next = [...rest.slice(0, at), column, ...rest.slice(at)];
  next.forEach((c, order) => {
    const current = need(tx.get('columns', c.id), 'column').data;
    if (current.order !== order) tx.put('columns', c.id, { ...current, order });
  });
}

export function deleteColumn(tx: Tx, id: string): void {
  need(tx.get('columns', id), 'column');
  removeColumnCards(tx, id);
  tx.remove('columns', id);
}

export function createCard(
  tx: Tx,
  columnId: string,
  title: string,
  fields: { description?: string; due?: string | null } = {},
  now: string = new Date().toISOString(),
): string {
  const column = need(tx.get('columns', columnId), 'column').data;
  const id = tx.newId();
  tx.put('cards', id, {
    id,
    boardId: column.boardId,
    columnId,
    title,
    description: fields.description ?? '',
    order: nextOrder(tx.state().index.cardsByColumn.get(columnId) ?? []),
    due: fields.due ?? null,
    done: null,
    archived: false,
    labelIds: [],
    createdAt: now,
  });
  return id;
}

function patchCard(tx: Tx, id: string, patch: Partial<Card>): void {
  const row = need(tx.get('cards', id), 'card');
  tx.put('cards', id, { ...row.data, ...patch });
}

export function updateCard(
  tx: Tx,
  id: string,
  patch: Partial<Pick<Card, 'title' | 'description' | 'due' | 'labelIds'>>,
): void {
  patchCard(tx, id, patch);
}

export function setCardDone(tx: Tx, id: string, done: string | null): void {
  patchCard(tx, id, { done });
}

export function archiveCard(tx: Tx, id: string): void {
  patchCard(tx, id, { archived: true });
}

export function deleteCard(tx: Tx, id: string): void {
  removeCardCascade(tx, id);
}

export function moveCard(tx: Tx, id: string, columnId: string, index: number): void {
  const card = need(tx.get('cards', id), 'card').data;
  const column = need(tx.get('columns', columnId), 'column').data;
  const target = tx.state().index.cardsByColumn.get(columnId) ?? [];
  const values = reorderValues(target, id, index);
  for (const [cardId, order] of values) {
    if (cardId === id) continue;
    const row = need(tx.get('cards', cardId), 'card').data;
    if (row.order !== order) tx.put('cards', cardId, { ...row, order });
  }
  tx.put('cards', id, { ...card, columnId, boardId: column.boardId, order: values.get(id) ?? index });
}

export function createLabel(tx: Tx, boardId: string, title: string, color: string): string {
  const key = tagKey(title);
  const existing = (tx.state().index.labelsByBoard.get(boardId) ?? []).find((l) => tagKey(l.title) === key);
  if (existing) return existing.id;
  const id = tx.newId();
  tx.put('labels', id, { id, boardId, title, color });
  return id;
}

function replaceLabel(tx: Tx, boardId: string, from: string, to: string | null): void {
  for (const [cardId, row] of tx.state().tables.cards) {
    if (row.data.boardId !== boardId || !row.data.labelIds.includes(from)) continue;
    const ids = row.data.labelIds.map((l) => (l === from ? to : l)).filter((l): l is string => l !== null);
    tx.put('cards', cardId, { ...row.data, labelIds: [...new Set(ids)] });
  }
}

export function updateLabel(tx: Tx, id: string, edit: { title?: string; color?: string }): void {
  const label = need(tx.get('labels', id), 'label').data;
  const other =
    edit.title === undefined
      ? undefined
      : (tx.state().index.labelsByBoard.get(label.boardId) ?? []).find(
          (l) => l.id !== id && tagKey(l.title) === tagKey(edit.title as string),
        );
  if (other) {
    replaceLabel(tx, label.boardId, id, other.id);
    tx.remove('labels', id);
    return;
  }
  tx.put('labels', id, { ...label, ...edit });
}

/** The label `from` goes, its cards carrying `into` instead (both of one board). */
export function mergeLabel(tx: Tx, from: string, into: string): void {
  const label = need(tx.get('labels', from), 'label').data;
  replaceLabel(tx, label.boardId, from, into);
  tx.remove('labels', from);
}

export function deleteLabel(tx: Tx, id: string): void {
  const label = need(tx.get('labels', id), 'label').data;
  replaceLabel(tx, label.boardId, id, null);
  tx.remove('labels', id);
}

export function addComment(tx: Tx, cardId: string, message: string, now: string): string {
  const id = tx.newId();
  const comment: Comment = { id, cardId, message, author: '', createdAt: now, mine: true };
  tx.put('comments', id, comment);
  return id;
}

/** Only my own comments can be edited or deleted: Deck refuses someone else's. */
export function editComment(tx: Tx, id: string, message: string): void {
  const row = need(tx.get('comments', id), 'comment');
  if (row.data.mine === false) return;
  tx.put('comments', id, { ...row.data, message });
}

export function deleteComment(tx: Tx, id: string): void {
  if (tx.get('comments', id)?.data.mine === false) return;
  tx.remove('comments', id);
}

export function setDraft(tx: Tx, key: string, draft: Omit<Draft, 'key' | 'rev'> | null): void {
  const existing = tx.get('drafts', key);
  if (draft === null) {
    if (existing) tx.remove('drafts', key);
    return;
  }
  tx.put('drafts', key, { ...draft, key, rev: (existing?.data.rev ?? 0) + 1 });
}
