// Backend-neutral entity types for the local-first store. Shapes mirror the
// Nextcloud sources (CalDAV lists, Deck boards) without depending on either.

import type { Task } from './types';

export interface TaskList {
  id: string;
  name: string;
  color: string;
  icon?: string;
  order: number;
  readOnly: boolean;
}

export interface TaskRecord {
  id: string;
  listId: string;
  task: Task;
}

export interface Board {
  id: string;
  title: string;
  color: string;
  archived: boolean;
  canManage: boolean;
  canEdit: boolean;
}

export interface Column {
  id: string;
  boardId: string;
  title: string;
  order: number;
  isDoneColumn?: boolean;
}

export interface Card {
  id: string;
  boardId: string;
  columnId: string;
  title: string;
  description: string;
  order: number;
  /** Due date in the format used by `src/model/due.ts`. */
  due: string | null;
  /** ISO instant, as in `DeckCard`. */
  done: string | null;
  archived: boolean;
  labelIds: string[];
  createdAt: string;
}

export interface Label {
  id: string;
  boardId: string;
  title: string;
  color: string;
}

export interface Comment {
  id: string;
  cardId: string;
  message: string;
  author: string;
  createdAt: string;
  mine: boolean;
}

/**
 * Orders ids numbers-first (numerically), then strings by UTF-16 code unit.
 * Code-unit comparison is used rather than `localeCompare` so the order is
 * the same on every device and locale.
 */
export function compareById(a: { id: string | number }, b: { id: string | number }): number {
  const aNum = typeof a.id === 'number';
  const bNum = typeof b.id === 'number';
  if (aNum && bNum) return (a.id as number) - (b.id as number);
  if (aNum) return -1;
  if (bNum) return 1;
  const aStr = a.id as string;
  const bStr = b.id as string;
  return aStr < bStr ? -1 : aStr > bStr ? 1 : 0;
}
