import {
  dueDate, isAllDay, localDayOf, parseTodo, shiftDay, updateTodoIcs, type Board, type Card, type Task, type TaskList, type TaskRecord,
} from '../../model';
import { fromDeckDate, toDeckDate } from '../deck/dates';
import type { MemoryDeckServer } from '../deck/memoryServer';
import type { DeckRequest } from '../deck/transport';
import { listDirty, sameTask, taskDirty, type BoardSync, type CardBase, type CardSync, type ColumnSync, type ListSync, type TaskSync } from '../engine/types';
import type { MemoryTodoStore } from '../memoryStore';
import { parseRowKey, rowKey } from '../store/localStore';
import type { Row, TableName } from '../store/types';
import { isObject } from '../sync/guards';
import type { SyncStore } from '../sync/store';
import type { MemoryListCollections } from './collections';
import { overlappingEdit } from './faults';

/**
 * The demo's Simulate Cloud Edits: edits "another device" makes on the demo server, aimed at the
 * device's pending changes (read from its records) so the next pass meets each conflict kind once:
 *
 * - reminders and cards: deleted here → edited in the cloud (`deletedEdited`); moved here → moved
 *   to a third list or column in the cloud, made there when there is none (`moveClash`); a date or
 *   link changed here → changed differently (`fields`); a title, notes or description changed here
 *   → changed where it was changed (a text clash: the device keeps a copy); any other change here →
 *   deleted in the cloud (`editedDeleted`). Each kind takes the first pending item it fits that no
 *   earlier kind took (kinds in that order, items in server order).
 * - lists and boards with pending changes the above left alone: the first list is deleted in the
 *   cloud (`containerGone`), the second turns read-only (`readOnly`); the first board is deleted.
 *   (A board that loses its rights discards what they no longer allow, #48: no conflict to reach.)
 *
 * With nothing pending anywhere, a line is added to the first open reminder's notes and the first
 * card's description, which merge. These requests come from another client: the network switch
 * doesn't stop them.
 */

export interface CloudEditsDeps {
  /** The device's records: its rows (`lists/…`, `tasks/…`, `boards/…`, `columns/…`, `cards/…`). */
  records: SyncStore;
  /** The demo adapter's id: the device's rows that sync with this server. */
  backend: string;
  todos: MemoryTodoStore;
  lists: MemoryListCollections;
  deck: MemoryDeckServer;
  now: () => Date;
}

/** The device's rows of this server (a create has no sync: its list's or board's tells), in key order. */
interface Device {
  lists: Map<string, Row<TaskList>>;
  tasks: Row<TaskRecord>[];
  boards: Map<string, Row<Board>>;
  columns: Map<string, Row<{ boardId: string }>>;
  cards: Row<Card>[];
}

/** The device's rows of each table, read where the `LocalStore` keeps them (`rowKey`). */
async function readDevice(records: SyncStore, backend: string): Promise<Device> {
  const read = async <T>(table: TableName): Promise<[string, Row<T>][]> => {
    try {
      const skip = () => undefined;
      const rows = await records.scan<Row<T>>(rowKey(table, ''), { onCorrupt: skip, onOtherVersion: skip });
      return rows.filter(({ value }) => isObject(value) && isObject(value.data)).map(({ key, value }) => [parseRowKey(key).id, value]);
    } catch {
      return [];
    }
  };
  const [lists, tasks, boards, columns, cards] = await Promise.all([
    read<TaskList>('lists'), read<TaskRecord>('tasks'), read<Board>('boards'), read<{ boardId: string }>('columns'), read<Card>('cards'),
  ]);
  const ours = <T>(rows: [string, Row<T>][]) => new Map(rows.filter(([, row]) => row.sync?.backend === backend));
  const device = { lists: ours(lists), boards: ours(boards) };
  const within = <T>(rows: [string, Row<T>][], container: (data: T) => boolean) =>
    rows.filter(([, row]) => (row.sync ? row.sync.backend === backend : container(row.data)));
  return {
    ...device,
    tasks: within(tasks, (data) => device.lists.has(data.listId)).map(([, row]) => row),
    columns: new Map(within(columns, (data) => device.boards.has(data.boardId))),
    cards: within(cards, (data) => device.boards.has(data.boardId)).map(([, row]) => row),
  };
}

type Kind = 'deletedEdited' | 'moveClash' | 'fields' | 'text' | 'editedDeleted';

/** Each kind with the first item it fits that no earlier kind took. */
function pick<P>(pending: readonly P[], fits: Record<Kind, (p: P) => boolean>): [Kind, P][] {
  const used = new Set<P>();
  const picked: [Kind, P][] = [];
  for (const kind of ['deletedEdited', 'moveClash', 'fields', 'text', 'editedDeleted'] as const) {
    const p = pending.find((item) => !used.has(item) && fits[kind](item));
    if (p === undefined) continue;
    used.add(p);
    picked.push([kind, p]);
  }
  return picked;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** A later schedule: `days` on, or that many days from yesterday when there was none (1: today). */
function laterSchedule(task: Task, now: Date, days = 1): Pick<Task, 'due' | 'start'> {
  const shift = (value: string | undefined) => {
    if (value === undefined) return undefined;
    return isAllDay(value) ? shiftDay(value, days) : new Date(dueDate(value).getTime() + days * DAY_MS).toISOString();
  };
  return task.due ? { due: shift(task.due), start: shift(task.start) } : { due: shiftDay(localDayOf(now), days - 1), start: task.start };
}

const scheduleKey = (t: Pick<Task, 'due' | 'start' | 'recurrence'>) => JSON.stringify([t.due, t.start, t.recurrence ?? null]);

// -- reminders and lists ---------------------------------------------------------------------------

interface PendingTask {
  href: string;
  /** The list the server has it in. */
  from: string;
  /** The list it was moved to here. */
  to?: string;
  cloud: Task;
  base: Task;
  mine: Task;
  deleted: boolean;
}

function pendingTasks(device: Device, todos: MemoryTodoStore): PendingTask[] {
  const pending: PendingTask[] = [];
  for (const row of device.tasks) {
    const sync = row.sync as TaskSync | undefined;
    const remote = sync?.remote;
    if (!sync || !remote?.etag || remote.moving || !sync.base || sync.held || sync.refused) continue;
    const ics = todos.objects.get(remote.href)?.ics;
    const cloud = ics === undefined ? undefined : parseTodo(ics)?.task;
    if (!cloud) continue;
    const at = (device.lists.get(row.data.listId)?.sync as ListSync | undefined)?.remote?.href;
    const to = at !== undefined && at !== remote.list ? at : undefined;
    const deleted = !!sync.deleted;
    if (!deleted && !to && sameTask(sync.base, row.data.task)) continue;
    pending.push({ href: remote.href, from: remote.list, to, cloud, base: sync.base, mine: row.data.task, deleted });
  }
  return pending.sort((a, b) => (a.href < b.href ? -1 : a.href > b.href ? 1 : 0));
}

const textChanged = (p: PendingTask) => p.mine.title !== p.base.title || (p.mine.notes ?? '') !== (p.base.notes ?? '');
const fieldChanged = (p: PendingTask) => scheduleKey(p.mine) !== scheduleKey(p.base) || (p.mine.url ?? '') !== (p.base.url ?? '');
const staying = (p: PendingTask) => !p.deleted && !p.to;

const TASK_FITS: Record<Kind, (p: PendingTask) => boolean> = {
  deletedEdited: (p) => p.deleted,
  moveClash: (p) => !p.deleted && !!p.to,
  fields: (p) => staying(p) && fieldChanged(p),
  text: (p) => staying(p) && textChanged(p),
  editedDeleted: staying,
};

/** A date or link of the reminder, changed differently from how the device changed it. */
function aimedField({ base, mine }: PendingTask, now: Date): Partial<Task> {
  if (scheduleKey(mine) !== scheduleKey(base)) {
    const later = laterSchedule(base, now);
    return scheduleKey({ ...base, ...later }) !== scheduleKey(mine) ? later : laterSchedule(base, now, 2);
  }
  const url = `${base.url ?? 'https://example.org/'}#cloud`;
  return { url: url !== mine.url ? url : `${url}-2` };
}

/** The title or notes, changed where the device changed them, so the merge can't settle it. */
function aimedText({ base, mine }: PendingTask): Partial<Task> {
  if (mine.title !== base.title) return { title: overlappingEdit(base.title, mine.title, 'words') };
  return { notes: overlappingEdit(base.notes ?? '', mine.notes ?? '', 'lines') };
}

/** Lists the device has pending work in (a change of its own or of one of its tasks), in listing order. */
function pendingLists(device: Device, lists: MemoryListCollections, skip: ReadonlySet<string>): string[] {
  const pending = new Set<string>();
  for (const [id, row] of device.lists) {
    const sync = row.sync as ListSync;
    const href = sync.remote?.href;
    if (!href || !sync.base || sync.deleted || sync.held || sync.refused || skip.has(href)) continue;
    if (listDirty(row) || device.tasks.some((task) => task.data.listId === id && taskDirty(task, href))) pending.add(href);
  }
  return lists.all().filter((list) => pending.has(list.url) && !list.readOnly && !lists.hidden.has(list.url)).map((list) => list.url);
}

function editReminders(deps: CloudEditsDeps, device: Device): number {
  const { todos, lists } = deps;
  const now = deps.now();
  const write = (p: PendingTask, patch: Partial<Task>) =>
    todos.tamper(p.href, (ics) => updateTodoIcs(ics, p.cloud, { ...p.cloud, ...patch }, now).ics);
  const picked = pick(pendingTasks(device, todos), TASK_FITS);
  const touched = new Set(picked.flatMap(([, p]) => [p.from, p.to ?? p.from]));
  const [gone, readOnly] = pendingLists(device, lists, touched);
  let edits = 0;
  for (const [kind, p] of picked) {
    if (kind === 'deletedEdited') write(p, { title: overlappingEdit(p.cloud.title, p.cloud.title, 'words') });
    else if (kind === 'fields') write(p, aimedField(p, now));
    else if (kind === 'text') write(p, aimedText(p));
    else if (kind === 'editedDeleted') todos.tamperDelete(p.href);
    else {
      const busy = new Set([p.from, p.to, gone, readOnly]);
      const third = lists.all().find((list) => !busy.has(list.url) && !list.readOnly && !lists.hidden.has(list.url))?.url ??
        spareList(lists);
      if (!todos.tamperMove(p.href, third)) continue;
    }
    edits++;
  }
  if (gone) {
    lists.remove(gone);
    edits++;
  }
  if (readOnly) {
    lists.setReadOnly(readOnly, true);
    edits++;
  }
  return edits;
}

/** A list made in the cloud for a move to go to. */
function spareList(lists: MemoryListCollections): string {
  const taken = new Set(lists.all().map((list) => list.url));
  let n = 1;
  while (taken.has(`memory://demo/cloud-${n}/`)) n++;
  return lists.add({ displayName: n === 1 ? 'Cloud' : `Cloud ${n}`, color: '#5856D6' }, `cloud-${n}`).url;
}

/** Without pending work: a line added to the first open reminder's notes (it merges). */
function editFirstReminder(deps: CloudEditsDeps): number {
  const { todos, lists } = deps;
  for (const list of lists.all()) {
    if (list.readOnly || lists.hidden.has(list.url)) continue;
    for (const [url, { ics }] of todos.objects) {
      if (!url.startsWith(list.url) || url.slice(list.url.length).includes('/')) continue;
      const cloud = parseTodo(ics)?.task;
      if (!cloud || cloud.completed) continue;
      const notes = cloud.notes ?? '';
      todos.tamper(url, (text) => updateTodoIcs(text, cloud, { ...cloud, notes: overlappingEdit(notes, notes, 'lines') }, deps.now()).ics);
      return 1;
    }
  }
  return 0;
}

// -- cards and boards ------------------------------------------------------------------------------

interface PendingCard {
  card: number;
  board: number;
  /** The stack the server has it in. */
  from: number;
  /** The stack of the column it was moved to here. */
  to?: number;
  base: CardBase;
  mine: Card;
  deleted: boolean;
}

const CHANGES = ['title', 'description', 'due', 'done', 'archived'] as const;

function cardChanged(base: CardBase, mine: Card): boolean {
  return CHANGES.some((key) => (base[key] ?? null) !== (mine[key] ?? null)) || base.labelIds.join() !== mine.labelIds.join();
}

/** The live board the device may write to (not deleted, archived or read-only). */
function writableBoard(deck: MemoryDeckServer, id: number) {
  const board = deck.board(id);
  return board && !board.deletedAt && !board.archived && board.canEdit ? board : undefined;
}

function pendingCards(device: Device, deck: MemoryDeckServer): PendingCard[] {
  const stackOf = (columnId: string) => (device.columns.get(columnId)?.sync as ColumnSync | undefined)?.remote?.id;
  const pending: PendingCard[] = [];
  for (const row of device.cards) {
    const sync = row.sync as CardSync | undefined;
    if (!sync?.remote || !sync.base || sync.held || sync.refused) continue;
    const card = deck.card(sync.remote.id);
    if (!card || card.deletedAt || card.archived || !writableBoard(deck, card.boardId)) continue;
    const moved = row.data.columnId !== sync.base.columnId;
    const to = moved ? stackOf(row.data.columnId) : undefined;
    const deleted = !!sync.deleted;
    if (!deleted && !moved && !cardChanged(sync.base, row.data)) continue;
    pending.push({ card: card.id, board: card.boardId, from: card.stackId, to, base: sync.base, mine: row.data, deleted });
  }
  return pending.sort((a, b) => a.card - b.card);
}

const settled = (p: PendingCard) => !p.deleted && p.mine.columnId === p.base.columnId;

const CARD_FITS: Record<Kind, (p: PendingCard) => boolean> = {
  deletedEdited: (p) => p.deleted,
  moveClash: (p) => !p.deleted && p.to !== undefined && p.to !== p.from,
  fields: (p) => settled(p) && (p.base.due ?? null) !== (p.mine.due ?? null),
  text: (p) => settled(p) && (p.base.title !== p.mine.title || p.base.description !== p.mine.description),
  editedDeleted: settled,
};

/** A request from another client: not stopped by the network switch. Undefined when refused. */
function serve(deck: MemoryDeckServer, req: DeckRequest): unknown {
  try {
    return deck.serve(req) ?? true;
  } catch {
    return undefined;
  }
}

/** A full card PUT as another client sends it, with `patch` over the card as the cloud has it. */
function putCard(deck: MemoryDeckServer, cardId: number, patch: { title?: string; description?: string; duedate?: string | null }): boolean {
  const card = deck.card(cardId);
  if (!card) return false;
  const body = {
    title: card.title, type: card.type, owner: card.owner, description: card.description, order: card.order,
    duedate: card.duedate, startdate: card.startdate, done: card.done, ...patch,
  };
  return serve(deck, { api: 'rest', method: 'PUT', path: `/boards/${card.boardId}/stacks/${card.stackId}/cards/${cardId}`, body }) !== undefined;
}

/** The board's live stacks, in order. */
function stacksOf(deck: MemoryDeckServer, boardId: number): { id: number; order: number }[] {
  return (serve(deck, { api: 'rest', method: 'GET', path: `/boards/${boardId}/stacks` }) as { id: number; order: number }[] | undefined) ?? [];
}

/** A due other than the device's: two days from today, or three when that is the device's. */
function aimedDue(p: PendingCard, now: Date): string {
  const day = (n: number) => toDeckDate(shiftDay(localDayOf(now), n));
  return fromDeckDate(day(2)) !== p.mine.due ? day(2) : day(3);
}

function aimedCardText({ base, mine }: PendingCard): { title?: string; description?: string } {
  if (mine.title !== base.title) return { title: overlappingEdit(base.title, mine.title, 'words') };
  return { description: overlappingEdit(base.description, mine.description, 'lines') };
}

/** Boards the device has pending work in (a change of its own or of one of its cards), by id. */
function pendingBoards(device: Device, deck: MemoryDeckServer, skip: ReadonlySet<number>): number[] {
  const pending: number[] = [];
  for (const [id, row] of device.boards) {
    const sync = row.sync as BoardSync;
    const remote = sync.remote?.id;
    if (remote === undefined || !sync.base || sync.deleted || sync.held || sync.refused || skip.has(remote)) continue;
    if (!writableBoard(deck, remote)?.canManage) continue;
    const own = row.data.title !== sync.base.title || row.data.color !== sync.base.color;
    if (own || device.cards.some((card) => {
      const s = card.sync as CardSync | undefined;
      return card.data.boardId === id && (!s?.remote || !s.base || !!s.deleted || s.base.columnId !== card.data.columnId || cardChanged(s.base, card.data));
    })) pending.push(remote);
  }
  return pending.sort((a, b) => a - b);
}

function editCards(deps: CloudEditsDeps, device: Device): number {
  const { deck } = deps;
  const now = deps.now();
  const picked = pick(pendingCards(device, deck), CARD_FITS);
  const [gone] = pendingBoards(device, deck, new Set(picked.map(([, p]) => p.board)));
  let edits = 0;
  for (const [kind, p] of picked) {
    let made: unknown;
    if (kind === 'deletedEdited') {
      const title = deck.card(p.card)!.title;
      made = putCard(deck, p.card, { title: overlappingEdit(title, title, 'words') });
    } else if (kind === 'fields') made = putCard(deck, p.card, { duedate: aimedDue(p, now) });
    else if (kind === 'text') made = putCard(deck, p.card, aimedCardText(p));
    else if (kind === 'editedDeleted') {
      made = serve(deck, { api: 'rest', method: 'DELETE', path: `/boards/${p.board}/stacks/${p.from}/cards/${p.card}` });
    } else {
      const stacks = stacksOf(deck, p.board);
      let third = stacks.find((s) => s.id !== p.from && s.id !== p.to)?.id;
      if (third === undefined) {
        const order = Math.max(0, ...stacks.map((s) => s.order)) + 1;
        third = (serve(deck, { api: 'rest', method: 'POST', path: `/boards/${p.board}/stacks`, body: { title: 'Cloud', order } }) as
          { id?: number } | undefined)?.id;
      }
      made = third !== undefined &&
        serve(deck, { api: 'ocs', method: 'PUT', path: `/apps/deck/api/v1.0/cards/${p.card}/reorder`, body: { stackId: third, order: 0 } });
    }
    if (made) edits++;
  }
  if (gone !== undefined && serve(deck, { api: 'rest', method: 'DELETE', path: `/boards/${gone}` })) edits++;
  return edits;
}

/** Without pending work: a line added to the first card's description (it merges). */
function editFirstCard(deck: MemoryDeckServer): number {
  const boards = (serve(deck, { api: 'rest', method: 'GET', path: '/boards' }) as { id: number }[] | undefined) ?? [];
  for (const { id } of boards) {
    if (!writableBoard(deck, id)) continue;
    for (const stack of stacksOf(deck, id)) {
      const first = (serve(deck, { api: 'rest', method: 'GET', path: `/boards/${id}/stacks/${stack.id}` }) as { cards?: { id: number }[] })?.cards?.[0];
      const card = first && deck.card(first.id);
      if (card) return putCard(deck, card.id, { description: overlappingEdit(card.description, card.description, 'lines') }) ? 1 : 0;
    }
  }
  return 0;
}

/** Makes the scripted cloud edits; resolves with how many were made. */
export async function simulateCloudEdits(deps: CloudEditsDeps): Promise<number> {
  const device = await readDevice(deps.records, deps.backend);
  const edits = editReminders(deps, device) + editCards(deps, device);
  return edits || editFirstReminder(deps) + editFirstCard(deps.deck);
}
