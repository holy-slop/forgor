/** R2 spike: fake Deck board (6 stacks x 50 cards) and its reducer. Throwaway. */

export interface FakeLabel {
  title: string;
  color: string;
}
export interface FakeCard {
  id: string;
  title: string;
  labels: FakeLabel[];
  due?: string;
  description?: string;
}
export interface FakeStack {
  id: string;
  title: string;
  cards: FakeCard[];
}

const LABELS: FakeLabel[] = [
  { title: 'Bug', color: '#FF3B30' },
  { title: 'Feature', color: '#34C759' },
  { title: 'Docs', color: '#007AFF' },
  { title: 'Urgent', color: '#FF9500' },
  { title: 'Design', color: '#AF52DE' },
];
const TITLES = ['Fix login redirect', 'Write release notes', 'Review pull request', 'Plan sprint', 'Update icons'];
const STACK_TITLES = ['Backlog', 'To Do', 'In Progress', 'Review', 'Done', 'Someday'];

export function makeBoard(stacks = 6, perStack = 50): FakeStack[] {
  return Array.from({ length: stacks }, (_, s) => ({
    id: `s${s}`,
    title: STACK_TITLES[s % STACK_TITLES.length],
    cards: Array.from({ length: perStack }, (_, i): FakeCard => {
      const n = s * 100 + i;
      const labelCount = n % 4; // 0..3
      return {
        id: `c${s}-${i}`,
        title: `${TITLES[n % TITLES.length]} #${i + 1}`,
        labels: LABELS.slice(n % 3, (n % 3) + labelCount),
        due: n % 3 === 0 ? `2026-12-${String(1 + (n % 28)).padStart(2, '0')}` : undefined,
        description:
          n % 2 === 0
            ? 'A longer description that should be cut after two lines so that the card stays compact in the column. It keeps going to make sure it wraps.'
            : undefined,
      };
    }),
  }));
}

export type BoardAction =
  | { type: 'add'; stackId: string; title: string }
  | { type: 'delete'; cardId: string }
  | { type: 'move'; cardId: string; toStackId: string }
  | { type: 'reorder'; stackId: string; from: number; to: number };

/** Immutable: stacks that did not change keep their identity (so memoised pages skip rendering). */
export function boardReducer(stacks: FakeStack[], action: BoardAction): FakeStack[] {
  switch (action.type) {
    case 'add':
      return stacks.map((s) =>
        s.id === action.stackId
          ? { ...s, cards: [{ id: `new-${s.cards.length}-${Math.random()}`, title: action.title, labels: [] }, ...s.cards] }
          : s
      );
    case 'delete':
      return stacks.map((s) =>
        s.cards.some((c) => c.id === action.cardId) ? { ...s, cards: s.cards.filter((c) => c.id !== action.cardId) } : s
      );
    case 'move': {
      const card = stacks.flatMap((s) => s.cards).find((c) => c.id === action.cardId);
      if (!card) return stacks;
      return stacks.map((s) => {
        if (s.id === action.toStackId) return { ...s, cards: [...s.cards.filter((c) => c.id !== card.id), card] };
        if (s.cards.some((c) => c.id === card.id)) return { ...s, cards: s.cards.filter((c) => c.id !== card.id) };
        return s;
      });
    }
    case 'reorder':
      return stacks.map((s) => {
        if (s.id !== action.stackId) return s;
        const cards = [...s.cards];
        const [moved] = cards.splice(action.from, 1);
        // SwiftUI's onMove destination is an index in the array before removal.
        cards.splice(action.to > action.from ? action.to - 1 : action.to, 0, moved);
        return { ...s, cards };
      });
  }
}
