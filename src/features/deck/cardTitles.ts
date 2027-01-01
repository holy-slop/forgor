import type { BoardSession } from '../../data/store/boardSession';
import type { Card, Task, VisibleRow } from '../../model';
import { initialState, type Action, type State } from '../../model/reducer';
import { insertCard } from './board';

/** The cards above a row, from the top. A row is right below the last of them that is still in the column. */
type Above = readonly string[];

/** The row of a card that isn't stored yet. Without `above` it is the column's last, whatever comes. */
interface Draft { uid: string; column: string; above?: Above; title: string }

/**
 * A board's titles as the keyboard hand-off of the task lists works with them (`useKeyboardHandoff`), where
 * every row is a reminder: a card stands as one with its title and nothing else. The cards themselves are in
 * the `BoardSession`; this has only the row being edited and the blank one.
 *
 * A row has a name (`uid`) for as long as the screen is open, its card's id or, for a card made here, the
 * name its blank row had. So the title field can go back into a new card, and its row isn't mounted anew when
 * the card is stored.
 */
export class CardTitles {
  private readonly names = new Map<string, string>();
  private readonly cards = new Map<string, string>();
  /**
   * By name, the title as the user got it or last typed it. Only a title that differs from it is written, so
   * that an untouched one can't undo a change from elsewhere.
   */
  private readonly known = new Map<string, string>();
  /** The rows made from each card. */
  private readonly rows = new WeakMap<Card, Task>();
  private readonly listeners = new Set<() => void>();
  private draft?: Draft;
  private editing?: string;
  /** Where the user was last. */
  private column?: string;
  /** The cards down to the edited one, as long as it is there and then as they were: the next row goes below them. */
  private place?: Above;
  private count = 0;
  private version = 0;
  private cached?: { of: object; version: number; ui: State; readOnly: boolean };

  constructor(private readonly session: BoardSession) {}

  subscribe = (listener: () => void) => {
    const stop = this.session.subscribe(listener);
    this.listeners.add(listener);
    return () => {
      stop();
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): { ui: State; readOnly: boolean } => {
    const of = this.session.getSnapshot();
    if (this.cached?.of === of && this.cached.version === this.version) return this.cached;
    this.remember();
    const tasks: Record<string, Task> = {};
    for (const { cards } of of.columns) {
      for (const card of cards) {
        const row = this.rowOf(card);
        tasks[row.uid] = row;
      }
    }
    const { draft, editing } = this;
    if (draft) tasks[draft.uid] = taskOf(draft.uid, draft.title);
    // Gone while its title is typed: it stays until the edit has ended, which offers the title for a new card.
    if (editing && !tasks[editing]) tasks[editing] = taskOf(editing, this.known.get(editing) ?? '');
    const ui: State = { ...initialState(tasks), editingUid: editing, draftUid: draft?.uid };
    this.cached = { of, version: this.version, ui, readOnly: !of.board.canEdit || !!of.removed };
    return this.cached;
  };

  /** The row of a card. The same object until the card changes. */
  rowOf(card: Card): Task {
    const uid = this.names.get(card.id) ?? card.id;
    let row = this.rows.get(card);
    if (row?.uid !== uid) this.rows.set(card, row = taskOf(uid, card.title, card.order));
    return row;
  }

  /** Notes where the draft and the edited card are now, for when the cards above go away. */
  private remember() {
    const { draft, editing, column } = this;
    if (draft?.above) {
      const cards = this.session.cardsOf(draft.column);
      draft.above = cards.slice(0, below(draft.above, cards)).map(card => card.id);
    }
    if (editing === undefined || column === undefined) return;
    this.place = this.downTo(editing, column) ?? this.place;
  }

  /** The cards of a column from the top down to this one. */
  private downTo(uid: string, column: string): Above | undefined {
    const cards = this.session.cardsOf(column);
    const at = cards.findIndex(card => this.rowOf(card).uid === uid);
    return at < 0 ? undefined : cards.slice(0, at + 1).map(card => card.id);
  }

  /** The card of a row. */
  card(uid: string): Card | undefined {
    return this.session.card(this.cards.get(uid) ?? uid);
  }

  private columnOf(uid: string): string | undefined {
    return this.draft?.uid === uid ? this.draft.column : this.card(uid)?.columnId;
  }

  /**
   * The row being edited, if the board has it in the column in which that began. Also on a board that has
   * become read-only: what was typed stays there, to be copied, until the user leaves it.
   */
  edited(): { uid: string; column: string } | undefined {
    const { editing: uid, column } = this;
    if (uid === undefined || column === undefined) return undefined;
    const isThere = this.session.getSnapshot().columns.some(c => c.id === column && (this.draft?.uid === uid || c.cards.some(card => this.rowOf(card).uid === uid)));
    return isThere ? { uid, column } : undefined;
  }

  /** Whether a row is said to be edited, there or not. */
  get isEditing() {
    return this.editing !== undefined;
  }

  /** The blank row, and its place among the cards of its column that are shown. */
  draftIn(column: string, shown: readonly Card[]): { uid: string; at: number } | undefined {
    const { draft } = this;
    if (draft?.column !== column) return undefined;
    return { uid: draft.uid, at: below(draft.above, shown) };
  }

  /** The rows of a column (else of the one the user is in) from top to bottom, as Backspace goes through them. */
  rowsIn(column = this.column): readonly VisibleRow[] {
    if (column === undefined) return [];
    const cards = this.session.cardsOf(column);
    const rows = cards.map(card => this.rowOf(card));
    const draft = this.draftIn(column, cards);
    if (draft) rows.splice(draft.at, 0, taskOf(draft.uid, this.draft!.title));
    return rows.map(task => ({ uid: task.uid, task, depth: 0, hasChildren: false, isCollapsed: false }));
  }

  private changed(): true {
    this.version++;
    for (const listener of [...this.listeners]) listener();
    return true;
  }

  private edit(uid: string) {
    this.editing = uid;
    this.column = this.columnOf(uid) ?? this.column;
    this.place = undefined;
    this.known.set(uid, this.card(uid)?.title.trim() ?? '');
  }

  /** Starts a blank row, or one with the title of a card that is gone. */
  private start(column: string, above?: Above, title = '') {
    this.draft = { uid: 'deck-' + this.count++, column, title, above };
    this.edit(this.draft.uid);
  }

  /** The + button: a new card at the end of `column`. */
  add(column: string): { uid: string; title: string } {
    const title = this.session.getSnapshot().recoveredTitle ?? '';
    this.start(column, undefined, title);
    this.changed();
    return { uid: this.editing!, title };
  }

  private dropDraft() {
    if (this.draft?.title) this.session.clearRecoveredTitle();
    this.draft = undefined;
  }

  private save(uid: string, typed: string) {
    const title = typed.trim();
    if (!title) return;
    const { draft } = this;
    if (draft?.uid === uid) {
      const { cards } = this.session.getSnapshot().columns.find(c => c.id === draft.column) ?? { cards: undefined };
      const id = cards && insertCard(this.session, draft.column, this.draftIn(draft.column, cards)!.at, title);
      this.dropDraft();
      if (id) {
        this.names.set(id, uid);
        this.cards.set(uid, id);
      } else if (!cards) this.session.recoverTitle(title);
    } else if (title !== this.known.get(uid)) {
      const card = this.card(uid);
      if (!card) this.session.recoverTitle(title);
      else if (card.title.trim() !== title) this.session.updateCard(card.id, { title });
    }
    this.known.set(uid, title);
  }

  /** A board that has become read-only takes no title. It says so, and the row stays as it is. */
  private refuses(uid: string, typed: string): boolean {
    const { board, removed } = this.session.getSnapshot();
    const title = typed.trim();
    if (board.canEdit || removed || !title || title === this.known.get(uid)) return false;
    if (this.draft?.uid === uid) this.session.createCard(this.draft.column, title);
    else {
      const card = this.card(uid);
      if (!card) return false;
      this.session.updateCard(card.id, { title });
    }
    return true;
  }

  /** What the hand-off asks of a list. */
  dispatch = (action: Action): boolean => {
    if ((action.type === 'rename' || action.type === 'blurEdit' || action.type === 'submitEdit') && this.refuses(action.uid, action.title)) {
      return false;
    }
    switch (action.type) {
      case 'startEditing':
        if (!this.getSnapshot().ui.tasks[action.uid]) return false;
        this.edit(action.uid);
        break;
      case 'rename':
        this.save(action.uid, action.title);
        break;
      case 'blurEdit':
      case 'submitEdit': {
        const { uid, title } = action;
        const wasEditing = this.editing === uid;
        // Where the user typed, also if the card has just gone from there.
        const column = wasEditing ? this.column : this.columnOf(uid) ?? this.column;
        this.save(uid, title);
        const place = (column === undefined ? undefined : this.downTo(uid, column)) ?? (wasEditing ? this.place : undefined);
        // Left blank.
        if (this.draft?.uid === uid) this.dropDraft();
        if (wasEditing) this.editing = undefined;
        if (action.type === 'submitEdit' && title.trim() && column !== undefined) {
          this.dropDraft();
          this.start(column, place);
        }
        break;
      }
      case 'addAtEnd':
        if (this.column === undefined) return false;
        this.dropDraft();
        this.start(this.column);
        break;
      case 'delete': {
        const card = this.card(action.uid);
        if (card) this.session.deleteCard(card.id);
        if (this.editing === action.uid) this.editing = undefined;
        break;
      }
      default:
        return false;
    }
    return this.changed();
  };

  /** Nothing is edited any more, whatever has become of the row. */
  stop() {
    if (this.editing === undefined && !this.draft) return;
    this.editing = undefined;
    this.draft = undefined;
    this.changed();
  }

  /** The card still has only the title it was stored with, whoever could have added something. */
  hasGainedNothing(saved: Task): boolean {
    const card = this.card(saved.uid);
    return !!card && card.title === saved.title && !card.description && !card.due && !card.done && !card.labelIds.length
      && !this.session.comments(card.id).length;
  }
}

const taskOf = (uid: string, title: string, sortOrder = 0): Task => ({ uid, title, sortOrder, completed: false, tags: [] });

/** The place right below the last of the cards `above` that is among `cards`. */
function below(above: Above | undefined, cards: readonly Card[]): number {
  if (!above) return cards.length;
  for (let i = above.length - 1; i >= 0; i--) {
    const at = cards.findIndex(card => card.id === above[i]);
    if (at >= 0) return at + 1;
  }
  return 0;
}
