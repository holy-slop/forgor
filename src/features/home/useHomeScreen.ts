import { useMemo, useState } from 'react';

import type { AccountConnection } from '../../data/account/connection';
import type { DemoFaults } from '../../data/demo';
import { errorCategory } from '../../data/errorText';
import type { BoardSession } from '../../data/store/boardSession';
import { selectBoards } from '../../data/store/selectors';
import { useEditingActivity } from '../../ui/editingActivity';
import { useQuery } from '../../ui/useQuery';
import { failureText } from '../account/failureText';
import { useBoardLabels } from '../deck/useBoardLabels';
import type { DetailsTarget } from '../tasks/details/session';
import { myTags } from './home';
import { useHome, type Draft, type Editor, type HomeServices } from './useHome';

export interface HomeScreenProps {
  services: HomeServices;
  navigate: (value: string) => void;
  active: boolean;
  /** The open sync issues (conflicts and storage issues): while any exist the ••• menu opens Sync Issues. */
  issues?: { count: number; open(): void };
  /** The connected demo server's faults: the ••• menu shows the Demo submenu while given. */
  faults?: DemoFaults;
  /**
   * The account: the ••• menu's Nextcloud… opens its sheet, and Sign In Again… shows while the
   * server refused the sign-in (`expired`; sync waits meanwhile, editing doesn't).
   */
  nextcloud?: { connection: AccountConnection; expired: boolean };
  /** Categories only. */
  log?: (message: string) => void;
}

/** The ••• menu's icons for New List, New Group and New Board. */
export const NEW_ICONS = { List: 'list.bullet', Group: 'folder', Board: 'rectangle.stack' } as const;

/** Home's data, what is open over it, and what its controls do. */
export function useHomeScreen({ services, active, nextcloud, log }: Pick<HomeScreenProps, 'services' | 'active' | 'nextcloud' | 'log'>) {
  const {
    home, rows, lists, tasks, refresh, reload, save, remove, move, editTag: applyTagEdit,
  } = useHome(services, active);
  const boards = useQuery(selectBoards);
  const labels = useBoardLabels();
  const [editing, setEditing] = useState(false);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [editor, setEditor] = useState<Editor>();
  const [boardSettings, setBoardSettings] = useState<BoardSession>();
  const [deletion, setDeletion] = useState<Editor>();
  // Why the open settings sheet could not save or delete.
  const [sheetError, setSheetError] = useState('');
  // A one-off message (the details sheet's list went away).
  const [notice, setNotice] = useState<string>();
  const [accountSheet, setAccountSheet] = useState(false);
  // A message about the account (Sign In Again refused).
  const [accountNotice, setAccountNotice] = useState<{ title: string; message: string }>();
  function signInAgain() {
    nextcloud?.connection.renew().catch((error) => {
      const message = failureText(error);
      if (message) setAccountNotice({ title: 'Nextcloud', message });
    });
  }
  const [query, setQuery] = useState('');
  // `searchable` doesn't report focus: a typed search counts as editing (the conflict editor waits).
  useEditingActivity(query !== '');
  const [creating, setCreating] = useState(false);
  const [details, setDetails] = useState<DetailsTarget | null>(null);
  const [tagSettings, setTagSettings] = useState<{ tag: string; color: string }>();
  const account = { tasks, lists };
  // A local edit: nothing to retry. It fails only on a bug, which the log names.
  function editTag(from: string, to: string | null) {
    setTagSettings(undefined);
    applyTagEdit(from, to).catch((error) => log?.(`tags: edit failed: ${errorCategory(error)}`));
  }
  function open(target: Editor) {
    setSheetError('');
    setEditor(target);
  }
  /** Closes the settings sheet, or keeps it open with why it failed. */
  function finish(failure: string | undefined) {
    if (failure) setSheetError(failure);
    else setEditor(undefined);
  }
  const tags = useMemo(() => myTags(home.tags, labels), [home.tags, labels]);
  const visible = useMemo(() => rows.filter(r => editing || r.kind === 'group' || !r.parent || !collapsed.includes(r.parent)),
    [rows, editing, collapsed]);

  return {
    home, rows, visible, lists, tasks, boards, tags, labels, account, refresh, reload, save, remove, move,
    editing, setEditing, collapsed, setCollapsed, query, setQuery,
    editor, setEditor, open, finish, sheetError, deletion, setDeletion, creating, setCreating,
    boardSettings, setBoardSettings, tagSettings, setTagSettings, editTag, details, setDetails,
    notice, setNotice, accountSheet, setAccountSheet, accountNotice, setAccountNotice, signInAgain,
    sheetShown: !!editor || creating || !!boardSettings || !!tagSettings || accountSheet,
    closeSheets() { setEditor(undefined); setCreating(false); setBoardSettings(undefined); setTagSettings(undefined); setAccountSheet(false); },
    confirmDeletion() { if (deletion) void remove(deletion).then(setNotice); setDeletion(undefined); },
    saveEditor(draft: Draft) { if (editor) void save(editor, draft).then(finish); },
    removeEditor() { if (editor) void remove(editor).then(finish); },
    editorTargetOf(row: typeof rows[number]): Editor {
      return row.kind === 'group' ? { kind: 'Group', item: row.group } : { kind: 'List', item: row.list };
    },
    toggleGroup(id: string) {
      setCollapsed(collapsed.includes(id) ? collapsed.filter(v => v !== id) : [...collapsed, id]);
    },
    deleteBoard(session: BoardSession) {
      services.boards.delete(session.boardId)
        .catch((error) => log?.(`deck: deleting a board failed: ${errorCategory(error)}`));
    },
    /** A read-only list's order is not ours to change: say so instead of snapping back silently. */
    drop(from: number[], to: number) {
      const refused = move(from, to);
      if (refused) setNotice(refused);
    },
  };
}
