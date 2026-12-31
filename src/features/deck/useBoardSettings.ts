import { useState, useSyncExternalStore, type ReactNode } from 'react';

import type { BoardSession, ColumnView } from '../../data/store/boardSession';
import type { Label } from '../../model';
import { sameColor } from '../../model/color';
import { displayColor, dropIndex } from './board';

/** The pages of Board Settings, swapped in place (no navigation stack in the sheet). */
export type BoardSettingsPage =
  | { kind: 'Board Settings' | 'Add Column' | 'Add Label' }
  | { kind: 'Rename Column'; column: ColumnView }
  | { kind: 'Edit Label'; label: Label };

type Confirm =
  | { kind: 'Archive Board' | 'Delete Board' }
  | { kind: 'Delete Column'; column: ColumnView }
  | { kind: 'Delete Label'; label: Label };

export interface BoardSettingsProps {
  session: BoardSession;
  onClose(): void;
  /** Deletes the board with what the device keeps about it (`BoardsSource.delete`); defaults to the session's. */
  deleteBoard?: () => void;
  /** Open on a page other than the main one (the empty board's Add Column). */
  start?: 'Add Column';
  /** The board's notice anchor, shown here while the sheet covers the board. */
  alert?: ReactNode;
}

/** The pages, the draft and the questions of Board Settings; both systems' `BoardSettings` draw it. */
export function useBoardSettings({ session, onClose, start, deleteBoard }: BoardSettingsProps) {
  const { board, columns, labels, archivable } = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const accent = displayColor(board.color);
  // The name and colour survive a visit to a column or tag page.
  const [draft, setDraft] = useState(() => ({ name: board.title, color: accent }));
  // What the sheet opened with: Done writes only what differs from it (byte-for-byte rule), and a
  // change made elsewhere while the sheet is open is not mistaken for an edit.
  const [opened] = useState(draft);
  const [page, setPage] = useState<BoardSettingsPage>({ kind: start ?? 'Board Settings' });
  const [confirm, setConfirm] = useState<Confirm>();
  const main = () => setPage({ kind: 'Board Settings' });

  const target = confirm?.kind === 'Delete Column' ? confirm.column.title
    : confirm?.kind === 'Delete Label' ? confirm.label.title : board.title;
  const action = confirm?.kind === 'Delete Label' ? 'Delete Tag' : confirm?.kind ?? 'Delete Board';
  const question = {
    asking: !!confirm,
    action,
    title: `${action} “${target}”?`,
    message: confirm?.kind === 'Delete Label' ? 'This tag will be removed from all cards.'
      : confirm?.kind === 'Delete Column' ? 'All cards in this column will also be deleted.'
      : confirm?.kind === 'Archive Board' ? 'The board and its cards move to the archive.'
      : 'All columns and cards on this board, archived cards too, will be deleted.',
    cancel: () => setConfirm(undefined),
    confirmed() {
      setConfirm(undefined);
      if (confirm?.kind === 'Delete Column') session.deleteColumn(confirm.column.id);
      else if (confirm?.kind === 'Delete Label') session.deleteLabel(confirm.label.id);
      else if (confirm) {
        onClose();
        if (confirm.kind === 'Archive Board') session.archiveBoard();
        else if (deleteBoard) deleteBoard();
        else session.deleteBoard();
      }
    },
  };

  return {
    board, columns, labels, archivable, accent, draft, setDraft, opened, page, setPage, main, setConfirm, question,
    /** Rename Column's Done, or Add Column's without a column. */
    saveColumn(column: ColumnView | undefined, name: string) {
      // `name` comes trimmed: compare it with the trimmed title, so an untouched Done writes nothing.
      if (!column) session.createColumn(name);
      else if (name !== column.title.trim()) session.renameColumn(column.id, name);
      main();
    },
    /** A column was dropped at `gap`; both count columns only. */
    dropColumn(from: number, gap: number) {
      const to = dropIndex(from, gap);
      if (to !== undefined && columns[from]) session.moveColumn(columns[from].id, to);
    },
    save({ name, color }: { name: string; color: string }) {
      const renamed = name !== opened.name.trim();
      const recoloured = !sameColor(color, opened.color);
      // Only what changed: an unchanged field keeps the live value, byte for byte.
      if (renamed || recoloured) session.updateBoard({ ...(renamed ? { title: name } : {}), ...(recoloured ? { color } : {}) });
      onClose();
    },
  };
}
