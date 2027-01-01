import { useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';

import type { Task } from '../../model';
import type { NativeField, TitleSource } from './handoffTypes';

/**
 * The text typed into title fields, for useKeyboardHandoff: the mounted native fields, the JS
 * mirror of what was typed per uid (`drafts`), the focus bookkeeping, and how to read the best
 * known title.
 *
 * `fresh` are the new rows that Android has stored although they are still being typed
 * (`useCommitOnLeave`), as they were stored. For the user they are as new as the draft row: left
 * blank, they go, unless they have got anything else since, here or from another device.
 *
 * `seen` is the stored title that the user has had in the edited row, and `doomed` are the emptied reminders that
 * Backspace has left, with that title: they go when their edit ends, as a blank draft does.
 */
export function useTypedTitles(controller: TitleSource) {
  const [fields] = useState(() => new Map<string, NativeField>());
  const [drafts] = useState(() => new Map<string, string>());
  const [fresh] = useState(() => new Map<string, Task>());
  const seenRef = useRef<{ uid: string; title: string } | undefined>(undefined);
  const [doomed] = useState(() => new Map<string, string>());
  const focusedRef = useRef<{ uid: string; field?: NativeField } | undefined>(undefined);
  const removingRef = useRef<string | undefined>(undefined);

  // A blank native read (including during detach) cannot veto a known draft title.
  const knownTitle = useMemo(() => (uid: string, value?: string) => {
    const native = value?.trim() ? value : fields.get(uid)?.current?.();
    if (native?.trim()) return native;
    return drafts.get(uid) ?? (fresh.has(uid) ? controller.getSnapshot().ui.tasks[uid]?.title : undefined) ?? '';
  }, [controller, fields, drafts, fresh]);

  const isNew = useMemo(() => (uid: string) => uid === controller.getSnapshot().ui.draftUid || fresh.has(uid), [controller, fresh]);

  /** Backspace may delete this reminder: it has no subtasks, hidden ones included, and nobody has renamed it meanwhile. */
  const canDelete = useMemo(() => (uid: string, title?: string) => {
    const { tasks } = controller.getSnapshot().ui;
    return !!title?.trim() && tasks[uid]?.title === title && !Object.values(tasks).some(task => task.parentUid === uid);
  }, [controller]);

  /** Ends the edit of a row with this title. */
  const endEdit = useMemo(() => (type: 'blurEdit' | 'submitEdit', uid: string, title: string) => {
    const saved = fresh.get(uid);
    const had = doomed.get(uid);
    doomed.delete(uid);
    if (seenRef.current?.uid === uid) seenRef.current = undefined;
    if (saved && !controller.getSnapshot().ui.tasks[uid]) {
      // Deleted meanwhile. The list would say that a change was not saved.
      fresh.delete(uid);
      return true;
    }
    if (!controller.dispatch({ type, uid, title })) return false;
    fresh.delete(uid);
    if (had !== undefined && !title.trim() && canDelete(uid, had)) controller.dispatch({ type: 'delete', uid });
    return !saved || !!title.trim() || !controller.hasGainedNothing(saved) || controller.dispatch({ type: 'delete', uid });
  }, [controller, fresh, doomed, canDelete]);

  return { fields, drafts, fresh, seenRef, doomed, canDelete, focusedRef, removingRef, knownTitle, isNew, endEdit };
}

type Typed = ReturnType<typeof useTypedTitles>;

/**
 * Commits every row still being typed when the app goes to the background and when the list
 * unmounts. A row can miss both focus and blur, including while another field retires.
 *
 * Android keeps the app running while Recents shows, and ends it there without giving JavaScript time for
 * anything. So on Android titles are also saved when the window loses the focus, as it does then; the
 * editing goes on, because a menu or the notifications take the focus too. `onSave` runs first.
 *
 * Returns what ends the editing at once, for a screen whose rows aren't all in one list.
 */
export function useCommitOnLeave({
  controller,
  drafts,
  fields,
  fresh,
  seenRef,
  knownTitle,
  isNew,
  endEdit,
  removingRef,
  focusedRef,
  setRetiring,
  onSave,
}: Pick<Typed, 'drafts' | 'fields' | 'fresh' | 'seenRef' | 'knownTitle' | 'isNew' | 'endEdit' | 'removingRef' | 'focusedRef'> & {
  controller: TitleSource;
  /** The state setter of the retiring row: the app going to the background stops showing it. */
  setRetiring: (none: undefined) => void;
  onSave?: () => void;
}) {
  const latestOnSave = useRef(onSave);
  useEffect(() => { latestOnSave.current = onSave; });
  const finish = useMemo(() => () => {
    for (const field of [...fields.values()]) field.settle?.();
    const ui = controller.getSnapshot().ui;
    const pending = new Set([...drafts.keys(), ui.editingUid, ui.draftUid]);
    removingRef.current = undefined;
    focusedRef.current = undefined;
    for (const uid of pending) {
      if (!uid) continue;
      const task = controller.getSnapshot().ui.tasks[uid];
      const title = isNew(uid)
        ? knownTitle(uid)
        : fields.get(uid)?.current?.() ?? drafts.get(uid) ?? task?.title;
      if (!task || endEdit('blurEdit', uid, title!)) {
        drafts.delete(uid);
      }
    }
  }, [controller, drafts, fields, knownTitle, isNew, endEdit, removingRef, focusedRef]);
  useEffect(() => {
    const save = () => {
      // The list would refuse with a notice, which takes the focus again, and so on without end. It refuses
      // nothing else below: a reminder that is gone is left out.
      if (controller.getSnapshot().readOnly) return;
      for (const field of [...fields.values()]) field.settle?.();
      const { editingUid } = controller.getSnapshot().ui;
      latestOnSave.current?.();
      for (const uid of new Set([...drafts.keys(), ...(editingUid ? [editingUid] : [])])) {
        const title = fields.get(uid)?.current?.() ?? drafts.get(uid);
        const task = controller.getSnapshot().ui.tasks[uid];
        if (!task || !title?.trim() || title === task.title) continue;
        const saved = fresh.get(uid);
        const isStillNew = saved ? controller.hasGainedNothing(saved) : isNew(uid);
        if (!controller.dispatch({ type: 'rename', uid, title })) continue;
        if (seenRef.current?.uid === uid && seenRef.current.title === task.title) seenRef.current = { uid, title };
        if (isStillNew) fresh.set(uid, controller.getSnapshot().ui.tasks[uid]);
        else fresh.delete(uid);
      }
    };
    const focus = Platform.OS === 'android' ? AppState.addEventListener('blur', save) : undefined;
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'background') {
        setRetiring(undefined);
        finish();
      }
    });
    return () => {
      subscription.remove();
      focus?.remove();
      finish();
    };
  }, [controller, drafts, fields, fresh, seenRef, isNew, finish, setRetiring]);
  return finish;
}
