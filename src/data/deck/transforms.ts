import { tagKey } from '../../model';
import { byOrder, endIndex, moveInList, nextOrder, reorderValues } from './order';
import { labelDelta, type DeckOp } from './ops';
import type { DeckBoard, DeckCard, DeckLabel, DeckStack } from './types';

/**
 * Pure board state transforms: the optimistic effect of each `DeckOp` (`applyOp`) and the helpers
 * the executor uses to fold server answers into the confirmed state. Ids are taken as given: run
 * `resolveOp` first so temporary ids that have a server id match the confirmed state.
 */

export interface BoardState {
  board: DeckBoard;
  removed?: boolean;
  stacks: DeckStack[];
}

/** How a write's answer folds into the confirmed state. */
export type Commit = (state: BoardState) => BoardState;

export function findCard(state: Pick<BoardState, 'stacks'>, id: number): DeckCard | undefined {
  for (const stack of state.stacks) {
    const card = stack.cards.find((c) => c.id === id);
    if (card) return card;
  }
  return undefined;
}

export function sortStacks(stacks: DeckStack[]): DeckStack[] {
  return [...stacks].sort(byOrder);
}

/** Board PUT returns current definitions. Preserve assignments only while their labels exist. */
export function withBoard(state: BoardState, board: DeckBoard): BoardState {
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
export function withCard(state: BoardState, id: number, fn: (card: DeckCard) => DeckCard | null): BoardState {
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
export function placeCard(state: BoardState, card: DeckCard): BoardState {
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
export function moveCardState(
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

/** The index function of a `moveCard` op's `index`. */
export function moveIndex(index: number | 'end'): (cards: DeckCard[], cardId: number) => number {
  return index === 'end' ? endIndex : () => Math.max(0, index);
}

/** Adds and removes labels (board definitions, then `extra`; a label in neither is not added). */
export function applyLabelDelta(
  card: DeckCard, delta: { added: number[]; removed: number[] }, board: DeckBoard, extra: readonly DeckLabel[] = [],
): DeckCard {
  let next = card;
  for (const id of delta.added) {
    const label = board.labels.find((l) => l.id === id) ?? extra.find((l) => l.id === id);
    if (label && !next.labels.some((l) => l.id === id)) next = { ...next, labels: [...next.labels, label] };
  }
  for (const id of delta.removed) {
    if (next.labels.some((l) => l.id === id)) next = { ...next, labels: next.labels.filter((l) => l.id !== id) };
  }
  return next;
}

/** Updates (or with no `value` deletes) a label on the board and on every card using it. */
export function withLabel(state: BoardState, id: number, value?: Partial<Omit<DeckLabel, 'id'>>): BoardState {
  const replace = (labels: DeckLabel[]) => value
    ? labels.map(l => l.id === id ? { ...l, ...value, id } : l)
    : labels.filter(l => l.id !== id);
  return {
    ...state,
    board: { ...state.board, labels: replace(state.board.labels) },
    stacks: state.stacks.map(stack => ({
      ...stack,
      cards: stack.cards.map(card => card.labels.some(l => l.id === id)
        ? { ...card, labels: replace(card.labels) } : card),
    })),
  };
}

/** Label `id` merged into `target`: the cards carrying it carry `target` (once), and it is gone. */
export function mergeLabelState(state: BoardState, id: number, target: DeckLabel): BoardState {
  const gone = withLabel(state, id);
  const carried = new Set(state.stacks.flatMap((s) => s.cards).filter((c) => c.labels.some((l) => l.id === id)).map((c) => c.id));
  if (!carried.size) return gone;
  return {
    ...gone,
    stacks: gone.stacks.map((stack) => ({
      ...stack,
      cards: stack.cards.map((c) => (carried.has(c.id) && !c.labels.some((l) => l.id === target.id)
        ? { ...c, labels: [...c.labels, target] } : c)),
    })),
  };
}

export function renameStackState(state: BoardState, id: number, title: string): BoardState {
  return { ...state, stacks: state.stacks.map((x) => (x.id === id ? { ...x, title } : x)) };
}

export function removeStackState(state: BoardState, id: number): BoardState {
  return { ...state, stacks: state.stacks.filter((x) => x.id !== id) };
}

/** Stacks with `id` at final index `toIndex`, renumbered 0, 1, 2, ... (unchanged stacks kept). */
export function reorderStacks(stacks: DeckStack[], id: number, toIndex: number): DeckStack[] {
  return moveInList(sortStacks(stacks), id, toIndex).map((x, i) => (x.order === i ? x : { ...x, order: i }));
}

export function removeBoardState(state: BoardState, archive: boolean): BoardState {
  return { ...state, removed: true, board: archive ? { ...state.board, archived: true } : state.board };
}

/**
 * The op's optimistic effect. Takes the op with ids resolved (`resolveOp`). A create whose item the
 * state already has (it got its server id and was read since) adds nothing: the item shows once.
 */
export function applyOp(state: BoardState, op: DeckOp): BoardState {
  switch (op.kind) {
    case 'createCard': {
      const stack = state.stacks.find((x) => x.id === op.stackId);
      if (!stack || findCard(state, op.tempId)) return state;
      return placeCard(state, {
        id: op.tempId, title: op.title, description: op.fields.description ?? '', stackId: op.stackId,
        order: nextOrder(stack.cards), duedate: op.fields.duedate ?? null, done: null, archived: false, labels: [],
        commentsCount: 0, lastModified: 0, ownerUid: '',
      });
    }
    case 'editCard': {
      const { labels, done, ...text } = op.fields;
      return withCard(state, op.cardId, (card) => {
        let next = card;
        if (Object.keys(text).length) next = { ...next, ...text };
        if (done !== undefined) next = { ...next, done: done === null ? null : (next.done ?? done) };
        // A tag held on labelGone isn't on the board any more: it shows until the user decides.
        if (labels) next = applyLabelDelta(next, labelDelta(op), state.board, op.hold?.label ? [op.hold.label] : []);
        return next;
      });
    }
    case 'moveCard':
      return moveCardState(state, op.cardId, op.stackId, moveIndex(op.index), op.at);
    case 'archiveCard':
    case 'deleteCard':
      return withCard(state, op.cardId, () => null);
    case 'createStack':
      if (state.stacks.some((x) => x.id === op.tempId)) return state;
      return {
        ...state,
        stacks: sortStacks([...state.stacks, { id: op.tempId, title: op.title, order: nextOrder(state.stacks), cards: [] }]),
      };
    case 'renameStack':
      return renameStackState(state, op.stackId, op.title);
    case 'moveStack':
      return { ...state, stacks: reorderStacks(state.stacks, op.stackId, op.index) };
    case 'deleteStack':
      return removeStackState(state, op.stackId);
    case 'createLabel':
      if (state.board.labels.some((l) => l.id === op.tempId)) return state;
      return { ...state, board: { ...state.board, labels: [...state.board.labels, { id: op.tempId, title: op.title, color: op.color }] } };
    case 'updateLabel': {
      // Renamed onto another tag's name (by key): it merges into that tag, as the executor does (#45).
      const title = op.patch.title;
      const other = title === undefined ? undefined
        : state.board.labels.find((l) => l.id !== op.labelId && tagKey(l.title) === tagKey(title));
      return other ? mergeLabelState(state, op.labelId, other) : withLabel(state, op.labelId, op.patch);
    }
    case 'deleteLabel':
      return withLabel(state, op.labelId);
    case 'updateBoard':
      return { ...state, board: { ...state.board, ...op.patch } };
    case 'archiveBoard':
    case 'deleteBoard':
      return removeBoardState(state, op.kind === 'archiveBoard');
    case 'createBoard':
    case 'addComment':
    case 'editComment':
    case 'deleteComment':
      return state;
  }
}
