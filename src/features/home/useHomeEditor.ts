import { useState, type ReactNode } from 'react';

import type { TaskList } from '../../model';
import { sameColor } from '../../model/color';
import { DEFAULT_LIST_COLOR } from '../../ui/color';
import { useNewLocation } from '../../ui/details/useLocation';
import type { SettingsDraft } from '../../ui/details/useSettingsDraft';
import type { Draft, Editor } from './useHome';

export interface HomeEditorProps {
  /** `dirty`: the filters have unsaved changes (Android asks before the sheet closes). */
  smart?: { name?: string; icon?: string; color?: string; filters: ReactNode; dirty?: boolean };
  editor: Editor; lists: readonly TaskList[]; close: () => void;
  /** `blocked`: a save is running (the smart list editor). */
  save: (draft: Draft) => void; remove?: () => void; blocked: boolean; error: string;
  /** Delete List runs, asking its server first what else it holds: the page is off and can't be closed. */
  waiting?: boolean;
}

/** What deleting a list or group does, for the question before it. */
export const deleteMessage = (kind: string) =>
  kind === 'List' ? 'All reminders in this list will be deleted.' : 'The lists and their reminders will stay.';

/** The label of the destructive row. */
export const deleteLabel = (kind: string, waiting: boolean) => (waiting ? 'Checking…' : 'Delete ' + kind);

function unchanged(opened: NonNullable<Draft['initial']>, draft: Draft, members: readonly string[]) {
  return draft.name === opened.name && sameColor(draft.color, opened.color) && (draft.icon || '') === (opened.icon || '')
    && draft.listIds.length === members.length && draft.listIds.every(listId => members.includes(listId));
}

/** What a settings page of Home starts with, a group's member lists, where a new list or board goes, and what Done writes. */
export function useHomeEditor({ editor, smart, save, close }: Pick<HomeEditorProps, 'editor' | 'smart' | 'save' | 'close'>) {
  const { kind, item } = editor;
  const initial = smart ? smart.name : kind === 'List' ? item?.name : kind === 'Group' ? item?.name : item?.title;
  const icon = smart ? smart.icon ?? 'list.bullet' : kind === 'List' ? item?.icon || 'list.bullet' : undefined;
  const initialColor = smart ? smart.color : kind === 'Group' ? undefined : item?.color;
  const color = kind === 'Group' && !smart ? undefined
    : initialColor ? '#' + initialColor.replace(/^#/, '') : DEFAULT_LIST_COLOR;
  const [listIds, setListIds] = useState(kind === 'Group' ? item?.listIds ?? [] : []);
  const members = item && kind === 'Group' ? item.listIds : [];
  const noun = smart ? 'Smart List' : kind;
  const creating = !item && smart?.name === undefined;
  const location = useNewLocation(item || smart || kind === 'Group' ? undefined : kind === 'List' ? 'list' : 'board');
  // What an existing list, group or board opened with, as the sheet shows it (a colourless list
  // shows the default colour). Smart lists save their filters on their own.
  const opened = item && !smart
    ? { name: (initial ?? '').trim(), color: color || DEFAULT_LIST_COLOR, icon: icon || '' } : undefined;
  function submit(draft: SettingsDraft) {
    const next = { ...draft, color: draft.color || DEFAULT_LIST_COLOR, listIds, ...(location.chosen === undefined ? {} : { location: location.chosen }) };
    if (!opened) return save(next);
    // Byte-for-byte rule: an untouched sheet writes nothing, a changed one only its changes.
    if (unchanged(opened, next, members)) close();
    else save({ ...next, initial: opened });
  }
  return {
    noun, creating, initial, icon, color, listIds, submit,
    /** New List and New Board: the Location row, while there is a choice. */
    newLocation: location.row,
    locationChanged: location.changed,
    toggleMember: (id: string) => setListIds(listIds.includes(id) ? listIds.filter(l => l !== id) : [...listIds, id]),
    membersChanged: listIds.length !== members.length || !listIds.every(id => members.includes(id)),
  };
}
