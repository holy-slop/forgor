import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';

import type { BoardSession, ColumnView } from '../../data/store/boardSession';
import type { Card } from '../../model';
import { useEditingActivity } from '../../ui/editingActivity';
import type { LatestList, TitleEditing } from '../tasks/handoffTypes';
import { rowsAround } from '../tasks/rowsAround';
import { useKeyboardHandoff } from '../tasks/useKeyboardHandoff';
import { CardTitles } from './cardTitles';

/** A row of a column: a card, or the blank row of a new one. `key` is the row's name in `CardTitles`. */
export interface EntryRow { key: string; column: string; card?: Card }

/**
 * Typing cards on a board where one title field goes from row to row (Android): the state and the rules of
 * `useCardEntry` there, which are those of a task list's rows. iOS has a field per row and its own rules.
 */
export function useCardEntryState(session: BoardSession, { onActiveFocus, onDelete }: {
  onActiveFocus?: () => void;
  onDelete?: (card: string) => void;
} = {}) {
  const [titles] = useState(() => new CardTitles(session));
  const { ui, readOnly } = useSyncExternalStore(titles.subscribe, titles.getSnapshot);
  const [latest] = useState((): LatestList => ({ get current() { return { state: titles.getSnapshot().ui, rows: titles.rowsIn() }; } }));
  const { drafts, fresh, editing, finish } = useKeyboardHandoff(titles, latest, { keepsStored: true });

  const edited = titles.edited();
  const { uid, column } = edited ?? {};
  const active = useMemo(() => uid === undefined || column === undefined ? undefined : { key: uid, column }, [uid, column]);
  useEditingActivity(!!active);

  const calls = useMemo(() => {
    /** Ends the entry (Back, another view or sheet): the typed title is saved, a blank row dropped. */
    const close = () => {
      finish();
      titles.stop();
      // What a read-only board has refused.
      drafts.clear();
      fresh.clear();
    };
    return {
      close,
      /** The + button: a new card at the end of `column`. */
      start(column: string) {
        if (editing.blocked()) return;
        close();
        const { uid, title } = titles.add(column);
        if (title) drafts.set(uid, title);
      },
      /** A tap on a card's title, in any column. */
      edit(card: Card) { editing.startEditing(titles.rowOf(card).uid); },
    };
  }, [titles, editing, finish, drafts, fresh]);

  // The card is gone or in another column (a sync, a move): what was typed is saved, or offered for a new card.
  // Also takes what the field handed over only when it went.
  useEffect(() => {
    if (!active && (titles.isEditing || drafts.size)) calls.close();
  }, [active, ui, titles, drafts, calls]);

  const [rowOf] = useState(() => {
    const rows = new WeakMap<Card, EntryRow>();
    return (card: Card): EntryRow => {
      const key = titles.rowOf(card).uid;
      let row = rows.get(card);
      if (row?.key !== key) rows.set(card, row = { key, column: card.columnId, card });
      return row;
    };
  });

  const field = useMemo((): Omit<TitleEditing, 'suspend' | 'resume' | 'unsaved' | 'abandon' | 'handOffToNewRow' | 'startEditing' | 'hasStored'> & { askDelete(uid: string): void } => ({
    ...editing,
    /** Backspace in the emptied title of a card: it comes back, and the question is the swipe's. */
    askDelete(uid) {
      const card = titles.card(uid);
      calls.close();
      if (card) onDelete?.(card.id);
    },
    focusTitle(uid, native) {
      editing.focusTitle(uid, native);
      if (titles.edited()?.uid === uid) onActiveFocus?.();
    },
  }), [editing, titles, calls, onActiveFocus, onDelete]);

  return {
    ...calls, active, drafts, field, readOnly,
    /** The rows of a column, or of those of its cards that a search leaves. */
    rows(column: Pick<ColumnView, 'id' | 'cards'>): readonly EntryRow[] {
      const rows = column.cards.map(rowOf);
      const draft = titles.draftIn(column.id, column.cards);
      if (draft) rows.splice(draft.at, 0, { key: draft.uid, column: column.id });
      return rows;
    },
    titleOf: (key: string) => drafts.get(key) ?? ui.tasks[key]?.title ?? '',
    /** Where Backspace leads from the row being edited. */
    around: () => rowsAround(titles.rowsIn(column), ui, 'subtasks'),
  };
}
