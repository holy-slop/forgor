import { useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';

import type { TaskListController } from '../../data/taskListController';
import type { NativeField } from './handoffTypes';

/**
 * The text typed into title fields, for useKeyboardHandoff: the mounted native fields, the JS
 * mirror of what was typed per uid (`drafts`), the focus bookkeeping, and how to read the best
 * known title. Also retires the session when the list leaves the account.
 */
export function useTypedTitles(controller: TaskListController) {
  // FX6 round 5: once the list left and this session's text was kept for Copy/Discard, the session
  // is retired for good. Every commit path (blur, Return, deadlines, unmount) goes through this
  // dispatch, so none of them can save that text, even after the list returns.
  const retiredRef = useRef(false);
  const dispatch = useMemo(
    () => (action: Parameters<TaskListController['dispatch']>[0]) => !retiredRef.current && controller.dispatch(action),
    [controller],
  );
  const [fields] = useState(() => new Map<string, NativeField>());
  const [drafts] = useState(() => new Map<string, string>());
  const focusedRef = useRef<{ uid: string; field?: NativeField } | undefined>(undefined);
  const removingRef = useRef<string | undefined>(undefined);
  const { draftUid } = controller.getSnapshot().ui;
  const detachedDraftRef = useRef<{ uid: string; field: NativeField } | undefined>(undefined);
  useEffect(() => {
    if (detachedDraftRef.current?.uid !== draftUid) detachedDraftRef.current = undefined;
  }, [draftUid]);

  // A blank native read (including during detach) cannot veto a known draft title.
  const knownTitle = useMemo(() => (uid: string, value?: string) => {
    const native = value?.trim() ? value : fields.get(uid)?.current?.();
    if (native?.trim()) return native;
    const pending = detachedDraftRef.current;
    const late = pending?.uid === uid ? pending.field.current?.() : undefined;
    return late?.trim() ? late : drafts.get(uid) ?? '';
  }, [fields, drafts]);

  // FX6 C1: if the list leaves the account while a title is being typed, the account store keeps
  // this text for Copy/Discard (never sent) instead of losing it, then retires this session.
  useEffect(() => controller.watchInput(() => {
    const { editingUid, draftUid } = controller.getSnapshot().ui;
    const typed: Record<string, string> = {};
    for (const uid of new Set([...fields.keys(), ...drafts.keys(), editingUid, draftUid])) {
      if (uid) typed[uid] = knownTitle(uid);
    }
    return typed;
  }, () => {
    retiredRef.current = true;
    drafts.clear();
    fields.clear();
    detachedDraftRef.current = undefined;
    focusedRef.current = undefined;
    removingRef.current = undefined;
  }), [controller, fields, drafts, knownTitle]);
  return { retiredRef, dispatch, fields, drafts, focusedRef, removingRef, detachedDraftRef, knownTitle };
}

type Typed = ReturnType<typeof useTypedTitles>;

/**
 * Commits every row still being typed when the app goes to the background and when the list
 * unmounts. A row can miss both focus and blur, including while another field retires.
 */
export function useCommitOnLeave({
  controller,
  dispatch,
  drafts,
  fields,
  knownTitle,
  removingRef,
  focusedRef,
  setRetiring,
}: Pick<Typed, 'dispatch' | 'drafts' | 'fields' | 'knownTitle' | 'removingRef' | 'focusedRef'> & {
  controller: TaskListController;
  /** The state setter of the retiring row: the app going to the background stops showing it. */
  setRetiring: (none: undefined) => void;
}) {
  useEffect(() => {
    const finish = () => {
      const ui = controller.getSnapshot().ui;
      const pending = new Set([...drafts.keys(), ui.editingUid, ui.draftUid]);
      removingRef.current = undefined;
      focusedRef.current = undefined;
      for (const uid of pending) {
        if (!uid) continue;
        const task = controller.getSnapshot().ui.tasks[uid];
        const title = uid === ui.draftUid
          ? knownTitle(uid)
          : fields.get(uid)?.current?.() ?? drafts.get(uid) ?? task?.title;
        if (!task || dispatch({ type: 'blurEdit', uid, title })) {
          drafts.delete(uid);
        }
      }
    };
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'background') {
        setRetiring(undefined);
        finish();
      }
    });
    return () => {
      subscription.remove();
      finish();
    };
  }, [controller, dispatch, drafts, fields, knownTitle, removingRef, focusedRef, setRetiring]);
}
