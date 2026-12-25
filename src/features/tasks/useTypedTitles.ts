import { useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';

import type { Action } from '../../model/reducer';
import type { ListSource } from '../sources';
import type { NativeField } from './handoffTypes';

/**
 * The text typed into title fields, for useKeyboardHandoff: the mounted native fields, the JS
 * mirror of what was typed per uid (`drafts`), the focus bookkeeping, and how to read the best
 * known title.
 */
export function useTypedTitles(controller: ListSource) {
  const dispatch = useMemo(() => (action: Action) => controller.dispatch(action), [controller]);
  const [fields] = useState(() => new Map<string, NativeField>());
  const [drafts] = useState(() => new Map<string, string>());
  const focusedRef = useRef<{ uid: string; field?: NativeField } | undefined>(undefined);
  const removingRef = useRef<string | undefined>(undefined);

  // A blank native read (including during detach) cannot veto a known draft title.
  const knownTitle = useMemo(() => (uid: string, value?: string) => {
    const native = value?.trim() ? value : fields.get(uid)?.current?.();
    return native?.trim() ? native : drafts.get(uid) ?? '';
  }, [fields, drafts]);

  return { dispatch, fields, drafts, focusedRef, removingRef, knownTitle };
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
  controller: ListSource;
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
