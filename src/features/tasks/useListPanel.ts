import { useRef, useState, useSyncExternalStore } from 'react';

import { tagIndex } from '../../model';
import { deleteTitle } from '../../ui/components/confirm';
import { useEditingActivity } from '../../ui/editingActivity';
import { useSheetFields } from '../../ui/details/sheetFields';
import { useTagColor } from '../../ui/TagColorContext';
import type { Draft } from '../home/useHome';
import { tagOptions } from './details/draft';
import { useRecentTags } from './details/useRecentTags';
import { planMove, blocksMove, datePatch, clearIds } from './listLogic';
import type { ListPanelProps } from './panelProps';

/** A list screen's open sheet: its draft, its title and buttons, and running its action. */
export function useListPanel({
  panel, batch, runMove, moving, source, account, meta, saveList, ids, apply, onClose, icon, deleteList, onDeleted,
}: ListPanelProps) {
  const recentTags = useRecentTags(meta);
  const tagColor = useTagColor();
  const lists = useSyncExternalStore(account.subscribe, () => account.lists());
  const allTasks = useSyncExternalStore(account.subscribe, () => account.tasks());
  const knownTags = panel.kind === 'tag' ? tagIndex(allTasks) : [];
  const snap = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const listId = source.listId;
  // Keep showing the list's settings while the sheet closes after Delete List removed it.
  const [kept, setKept] = useState(lists.find((l) => l.id === listId));
  const found = lists.find((l) => l.id === listId);
  if (found && found !== kept) setKept(found);
  const item = found ?? kept;
  const [presented, setPresented] = useState(true);
  // An open panel holds a draft: the conflict editor waits for it.
  useEditingActivity(presented);
  const success = useRef(false);
  const deleted = useRef(false);
  const working = useRef(false);
  const [busy, setBusy] = useState(false);
  /** Delete List runs. */
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState('');
  const [due, setDue] = useState<string | null>();
  const patch = datePatch(due);
  const [tags, showTags] = useState<string[]>([]);
  // As of the last event, which may not have been drawn yet.
  const latestTags = useRef(tags);
  const setTags = (next: string[]) => {
    latestTags.current = next;
    showTags(next);
  };
  const [list, setList] = useState(listId);
  const plan = panel.kind === 'move' ? (batch ?? planMove(snap.ui.tasks, ids, listId, list)) : undefined;
  const refused = plan && blocksMove(plan, snap.ui.tasks, snap.refusedEdit?.uid);
  const [now] = useState(() => new Date());
  const locked = moving || busy;
  const destructive = panel.kind === 'delete' || panel.kind === 'clear';
  const targets = panel.kind === 'clear' ? clearIds(snap.ui.tasks, panel.months, now) : ids;
  const title =
    panel.kind === 'move'
      ? 'Move to List'
      : panel.kind === 'date'
        ? 'Date'
        : panel.kind === 'tag'
          ? 'Add Tags'
          : panel.kind === 'clear'
            ? 'Clear Completed'
            : deleteTitle(targets.length);
  const { fields, hasText } = useSheetFields();
  const invalid =
    panel.kind === 'move'
      ? !plan?.items.length || plan.to === listId || !!refused
      : panel.kind === 'date'
        ? !patch
        : panel.kind === 'tag'
          ? !tags.length && !hasText
          : destructive && !targets.length;
  function close() {
    if (!working.current) setPresented(false);
  }
  /** Runs a sheet action; the sheet closes unless it throws (the error shows) or resolves `false`. */
  async function run(operation: () => Promise<boolean | void>) {
    if (working.current || snap.readOnly) return;
    working.current = true;
    setBusy(true);
    setError('');
    try {
      if ((await operation()) === false) return;
      success.current = true;
      setPresented(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save. Try again.');
    } finally {
      working.current = false;
      setBusy(false);
      setRemoving(false);
    }
  }
  async function submit() {
    // A stopped move keeps the sheet open with its message and Retry.
    if (panel.kind === 'move') return !!plan && !(await runMove(plan)).message;
    if (destructive && source.getSnapshot().ui.tasks !== snap.ui.tasks) {
      throw new Error('Reminders changed. Check the selection and try again.');
    } else if (
      panel.kind === 'info' ||
      !apply(
        targets,
        panel.kind === 'clear'
          ? 'clear'
          : destructive
            ? 'delete'
            : panel.kind === 'tag'
              ? { tags: latestTags.current }
              : (patch ?? {}),
      )
    )
      throw new Error('Changes could not be saved.');
    // Best effort: a failed write only loses the recency hint.
    if (panel.kind === 'tag') meta.noteTagsUsed(latestTags.current).catch(() => {});
  }
  const done = destructive ? 'Delete' : batch?.message ? 'Retry' : 'Done';
  return {
    lists, presented, close, title, done, destructive, count: targets.length, locked, error, readOnly: snap.readOnly,
    /** For the sheet to provide. */
    fields,
    /** Text is left in Add Tag, which Done adds. */
    hasText,
    /** Done, Retry or Delete is off. */
    doneDisabled: locked || snap.readOnly || invalid,
    submit: () => {
      fields.finish();
      if (!invalid && (panel.kind !== 'tag' || latestTags.current.length)) void run(submit);
    },
    /** The sheet has gone. */
    dismissed: () => {
      onClose(success.current);
      if (deleted.current) onDeleted?.();
    },
    due, setDue, tags, setTags, latestTags: () => latestTags.current, list, setList, refused,
    /** What the tag combobox lists. */
    tagField: {
      options: (typed: string) => tagOptions({ known: knownTags, recent: recentTags, applied: tags, typed }),
      known: [...recentTags, ...knownTags.map((e) => e.tag)],
      color: tagColor,
    },
    destination: batch && (lists.find((l) => l.id === batch.to)?.name ?? 'Unavailable'),
    /** List Settings; undefined in the other sheets. */
    settings: panel.kind === 'info' && item ? {
      waiting: removing,
      item: { ...item, icon: item.icon || icon },
      remove: deleteList && !item.readOnly && !snap.readOnly ? () => void run(async () => {
        setRemoving(true);
        const failure = await deleteList();
        if (failure) throw new Error(failure);
        deleted.current = true;
      }) : undefined,
      save: (draft: Draft) =>
        void run(async () => {
          try {
            await saveList(draft);
          } catch {
            throw new Error('Could not update list information. Try again.');
          }
        }),
    } : undefined,
  };
}
