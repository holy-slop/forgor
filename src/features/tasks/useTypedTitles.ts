import { useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';

import { isBlank, withoutRow } from '../../model';
import type { ListSource } from '../sources';
import type { NativeField } from './handoffTypes';

/**
 * The text typed into title fields, for useKeyboardHandoff: the mounted native fields, the JS
 * mirror of what was typed per uid (`drafts`), the focus bookkeeping, and how to read the best
 * known title.
 *
 * `fresh` are the new rows that Android has stored although they are still being typed
 * (`useCommitOnLeave`). For the user they are as new as the draft row: left blank, they go.
 */
export function useTypedTitles(controller: ListSource) {
  const [fields] = useState(() => new Map<string, NativeField>());
  const [drafts] = useState(() => new Map<string, string>());
  const [fresh] = useState(() => new Set<string>());
  const focusedRef = useRef<{ uid: string; field?: NativeField } | undefined>(undefined);
  const removingRef = useRef<string | undefined>(undefined);

  // A blank native read (including during detach) cannot veto a known draft title.
  const knownTitle = useMemo(() => (uid: string, value?: string) => {
    const native = value?.trim() ? value : fields.get(uid)?.current?.();
    if (native?.trim()) return native;
    return drafts.get(uid) ?? (fresh.has(uid) ? controller.getSnapshot().ui.tasks[uid]?.title : undefined) ?? '';
  }, [controller, fields, drafts, fresh]);

  const isNew = useMemo(() => (uid: string) => uid === controller.getSnapshot().ui.draftUid || fresh.has(uid), [controller, fresh]);

  /** Ends the edit of a row with this title. */
  const endEdit = useMemo(() => (type: 'blurEdit' | 'submitEdit', uid: string, title: string) => {
    if (!controller.dispatch({ type, uid, title })) return false;
    if (!fresh.delete(uid) || !isBlank(title)) return true;
    const { tasks } = controller.getSnapshot().ui;
    return !tasks[uid] || controller.dispatch({ type: 'setTasks', tasks: withoutRow(tasks, uid) });
  }, [controller, fresh]);

  return { fields, drafts, fresh, focusedRef, removingRef, knownTitle, isNew, endEdit };
}

type Typed = ReturnType<typeof useTypedTitles>;

/**
 * Commits every row still being typed when the app goes to the background and when the list
 * unmounts. A row can miss both focus and blur, including while another field retires.
 *
 * Android keeps the app running while Recents shows, and ends it there without giving JavaScript time for
 * anything. So on Android titles are also saved when the window loses the focus, as it does then; the
 * editing goes on, because a menu or the notifications take the focus too. `onSave` runs first.
 */
export function useCommitOnLeave({
  controller,
  drafts,
  fields,
  fresh,
  knownTitle,
  isNew,
  endEdit,
  removingRef,
  focusedRef,
  setRetiring,
  onSave,
}: Pick<Typed, 'drafts' | 'fields' | 'fresh' | 'knownTitle' | 'isNew' | 'endEdit' | 'removingRef' | 'focusedRef'> & {
  controller: ListSource;
  /** The state setter of the retiring row: the app going to the background stops showing it. */
  setRetiring: (none: undefined) => void;
  onSave?: () => void;
}) {
  const latestOnSave = useRef(onSave);
  useEffect(() => { latestOnSave.current = onSave; });
  useEffect(() => {
    const finish = () => {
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
    };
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
        const wasNew = isNew(uid);
        if (controller.dispatch({ type: 'rename', uid, title }) && wasNew) fresh.add(uid);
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
  }, [controller, drafts, fields, fresh, knownTitle, isNew, endEdit, removingRef, focusedRef, setRetiring]);
}
