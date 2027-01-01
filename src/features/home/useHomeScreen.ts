import { useMemo, useRef, useState } from 'react';

import type { AccountConnection } from '../../data/account/connection';
import type { DemoFaults } from '../../data/demo';
import { errorCategory, errorText } from '../../data/errorText';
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
  const [editor, showEditor] = useState<Editor>();
  /** The open settings page as of the last event: what a save or delete that ends later may close. */
  const opened = useRef<Editor>(undefined);
  /** The settings page whose save runs: a second tap on Done must not make a second list, board or group. */
  const saving = useRef<Editor>(undefined);
  const setEditor = (target: Editor | undefined) => {
    opened.current = target;
    showEditor(target);
  };
  /** The lists being deleted: their server is asked first what else they hold, which can take seconds. */
  const [checking, setChecking] = useState<readonly string[]>([]);
  const inCheck = useRef(new Set<string>());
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
  /** Closes the settings page `target`, or keeps it open with why it failed. Another page is open by now: it stays, and the failure is told by itself. */
  function finish(target: Editor, failure: string | undefined) {
    if (opened.current !== target) {
      if (failure) setNotice(failure);
    } else if (failure) setSheetError(failure);
    else setEditor(undefined);
  }
  const listIdOf = (target: Editor | undefined) => (target?.kind === 'List' ? target.item?.id : undefined);
  const isChecking = (target: Editor | undefined) => checking.includes(listIdOf(target) ?? '');
  /** Deletes a list or group; a list counts as `checking` until `then` hears why it couldn't, if so. */
  function deleteItem(target: Editor, then: (failure: string | undefined) => void) {
    const id = listIdOf(target);
    if (id !== undefined) {
      if (inCheck.current.has(id)) return;
      inCheck.current.add(id);
      setChecking([...inCheck.current]);
    }
    void remove(target).catch(errorText).then((failure) => {
      if (id !== undefined) {
        inCheck.current.delete(id);
        setChecking([...inCheck.current]);
      }
      then(failure);
    });
  }
  const waiting = isChecking(editor);
  const closeEditor = () => { if (!inCheck.current.has(listIdOf(opened.current) ?? '')) setEditor(undefined); };
  const tags = useMemo(() => myTags(home.tags, labels), [home.tags, labels]);
  const visible = useMemo(() => rows.filter(r => editing || r.kind === 'group' || !r.parent || !collapsed.includes(r.parent)),
    [rows, editing, collapsed]);

  return {
    home, rows, visible, lists, boards, tags, labels, account, refresh, reload,
    editing, setEditing, collapsed, query, setQuery,
    editor, closeEditor, open, isChecking,
    /** The open page's list is being deleted: nothing in the page works, or closes it. */
    waiting, sheetError, deletion, setDeletion, creating, setCreating,
    boardSettings, setBoardSettings, tagSettings, setTagSettings, editTag, details, setDetails,
    notice, setNotice, accountSheet, setAccountSheet, accountNotice, setAccountNotice, signInAgain,
    sheetShown: !!editor || creating || !!boardSettings || !!tagSettings || accountSheet,
    closeSheets() { closeEditor(); setCreating(false); setBoardSettings(undefined); setTagSettings(undefined); setAccountSheet(false); },
    confirmDeletion() { if (deletion) deleteItem(deletion, setNotice); setDeletion(undefined); },
    saveEditor(draft: Draft) {
      // `editor` is as old as what is drawn: the page may have saved and closed since.
      if (!editor || opened.current !== editor || saving.current === editor) return;
      saving.current = editor;
      void save(editor, draft).catch(errorText).then((failure) => {
        if (saving.current === editor) saving.current = undefined;
        finish(editor, failure);
      });
    },
    removeEditor() { if (editor) deleteItem(editor, (failure) => finish(editor, failure)); },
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
