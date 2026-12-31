import type { BoardSession } from '../../data/store/boardSession';
import type { Card, Task, VisibleRow } from '../../model';
import { initialState, type Action, type State } from '../../model/reducer';
import { insertCard } from './board';

/** The row of a card that isn't stored yet: right below the card `after`, or at `index` once that one is gone. */
interface Draft { uid: string; column: string; after?: string; index: number; title: string }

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
  /** Where the user was last. A row started below a card that is gone comes last there. */
  private column?: string;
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

  private card(uid: string): Card | undefined {
    return this.session.card(this.cards.get(uid) ?? uid);
  }

  private columnOf(uid: string): string | undefined {
    return this.draft?.uid === uid ? this.draft.column : this.card(uid)?.columnId;
  }

  /** The row being edited, if it still can be and the board has it in the column in which that began. */
  edited(): { uid: string; column: string } | undefined {
    const { editing: uid, column } = this;
    if (uid === undefined || column === undefined) return undefined;
    const { board, columns } = this.session.getSnapshot();
    const isThere = board.canEdit && columns.some(c => c.id === column && (this.draft?.uid === uid || c.cards.some(card => this.rowOf(card).uid === uid)));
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
    const after = shown.findIndex(card => card.id === draft.after);
    return { uid: draft.uid, at: after >= 0 ? after + 1 : Math.min(draft.index, shown.length) };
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
    this.known.set(uid, this.card(uid)?.title.trim() ?? '');
  }

  /** Starts a blank row, or one with the title of a card that is gone. */
  private start(column: string, place: Pick<Draft, 'after' | 'index'>, title = '') {
    this.draft = { uid: 'deck-' + this.count++, column, title, ...place };
    this.edit(this.draft.uid);
  }

  /** The + button: a new card at the end of `column`. */
  add(column: string): { uid: string; title: string } {
    const title = this.session.getSnapshot().recoveredTitle ?? '';
    this.start(column, { index: Infinity }, title);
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

  /** What the hand-off asks of a list. */
  dispatch = (action: Action): boolean => {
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
        const column = this.columnOf(uid) ?? this.column;
        this.save(uid, title);
        // Left blank.
        if (this.draft?.uid === uid) this.dropDraft();
        if (wasEditing) this.editing = undefined;
        if (action.type === 'submitEdit' && title.trim() && column !== undefined) {
          this.dropDraft();
          this.start(column, { after: this.card(uid)?.id, index: Infinity });
        }
        break;
      }
      case 'addAtEnd':
        if (this.column === undefined) return false;
        this.dropDraft();
        this.start(this.column, { index: Infinity });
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
