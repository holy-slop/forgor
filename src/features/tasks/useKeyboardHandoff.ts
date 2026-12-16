import { type RefObject, useEffect, useMemo, useRef, useState } from 'react';

import type { TaskListController } from '../../data/taskListController';
import type { State, VisibleRow } from '../../model';

/** The latest state and visible rows, for event handlers (kept current by the screen). */
export type LatestList = RefObject<{ state: State; rows: readonly VisibleRow[] }>;

/** What a row's title editor calls (see EditableTitle). */
type NativeField = { blur(): Promise<void> };

export interface TitleEditing {
  registerField: (uid: string, field: NativeField | null) => void;
  blocked: () => boolean;
  suspend: () => Promise<boolean>;
  resume: () => void;
  startEditing: (uid: string) => void;
  submitTitle: (uid: string, title: string) => void;
  blurTitle: (uid: string, title: string) => void;
  focusTitle: (uid: string) => void;
  /** Backspace in an empty title: delete the row, continue editing the previous one. */
  backspaceEmpty: (uid: string) => void;
  /** Call before the + button adds a row, so the keyboard moves straight to the new row. */
  handOffToNewRow: () => void;
}

const RETIRE_FALLBACK_MS = 800;

/**
 * Reminders' keyboard flow without the keyboard dipping between rows.
 *
 * After Return (or Backspace on an empty row, or the + button), the previous row keeps its focused
 * TextField mounted ("retiring") until the new row's field reports focus, so UIKit hands first
 * responder over directly and the keyboard stays up. If focus never arrives, the retiring row is
 * committed after 800 ms. `drafts` mirrors the typed text per uid in JS, so a commit never depends
 * on a native view still being alive.
 *
 * Leaving the list ends editing: the typed text is kept (a blank row goes), and the list does not
 * reopen with a row in edit mode (the controller outlives the screen).
 */
export function useKeyboardHandoff(controller: TaskListController, latest: LatestList) {
  const dispatch = controller.dispatch;
  const suspended = useRef(false);
  const [fields] = useState(() => new Map<string, NativeField>());
  const [drafts] = useState(() => new Map<string, string>());

  useEffect(
    () => () => {
      const { editingUid, tasks } = controller.getSnapshot().ui;
      if (!editingUid) return;
      const draft = drafts.get(editingUid);
      drafts.delete(editingUid);
      controller.dispatch({ type: 'blurEdit', uid: editingUid, title: draft ?? tasks[editingUid]?.title ?? '' });
    },
    [controller, drafts]
  );

  /** Row emptied with Backspace, deleted when the row above reports focus. */
  const removingRef = useRef<string | undefined>(undefined);

  const [retiringUid, setRetiringUid] = useState<string | undefined>();
  useEffect(() => {
    if (!retiringUid) return;
    const id = setTimeout(() => {
      if (suspended.current || controller.getSnapshot().reserved) return;
      if (removingRef.current === retiringUid) removingRef.current = undefined;
      const draft = drafts.get(retiringUid);
      if (draft !== undefined) {
        drafts.delete(retiringUid);
        dispatch({ type: 'blurEdit', uid: retiringUid, title: draft });
      }
      setRetiringUid(undefined);
    }, RETIRE_FALLBACK_MS);
    return () => clearTimeout(id);
  }, [controller, retiringUid, drafts, dispatch]);

  const blocked = useMemo(() => () => {
    const snap = controller.getSnapshot();
    return suspended.current || snap.reserved || snap.readOnly;
  }, [controller]);

  const editing: TitleEditing = useMemo(
    () => ({
      registerField(uid, field) {
        if (field) fields.set(uid, field);
        else fields.delete(uid);
      },
      blocked,
      async suspend() {
        if (suspended.current || controller.getSnapshot().reserved) return false;
        suspended.current = true;
        removingRef.current = undefined;
        const blurs = Array.from(fields.values(), field => field.blur());
        setRetiringUid(undefined);
        await Promise.allSettled(blurs);
        // A refresh can remove rows while native fields resign focus.
        const { editingUid, tasks } = controller.getSnapshot().ui;
        for (const uid of drafts.keys()) {
          if (!tasks[uid]) drafts.delete(uid);
        }
        if (editingUid && !drafts.has(editingUid) && tasks[editingUid]) {
          drafts.set(editingUid, tasks[editingUid].title);
        }
        for (const [uid, title] of drafts) {
          if (!dispatch({ type: 'blurEdit', uid, title })) {
            suspended.current = false;
            return false;
          }
          drafts.delete(uid);
        }
        return true;
      },
      resume() {
        suspended.current = false;
      },
      startEditing(uid) {
        if (blocked()) return;
        const prev = latest.current.state.editingUid;
        if (prev && prev !== uid) setRetiringUid(prev);
        dispatch({ type: 'startEditing', uid });
      },
      submitTitle(uid, title) {
        if (blocked()) return;
        drafts.delete(uid);
        if (title.trim() !== '') setRetiringUid(uid);
        dispatch({ type: 'submitEdit', uid, title });
      },
      blurTitle(uid, title) {
        // With Backspace UIKit may report blur before the destination is focused.
        if (blocked() || removingRef.current === uid) return;
        if (!title && !controller.getSnapshot().ui.tasks[uid]) return;
        drafts.delete(uid);
        setRetiringUid((r) => (r === uid ? undefined : r));
        dispatch({ type: 'blurEdit', uid, title });
      },
      focusTitle(uid) {
        if (blocked()) return;
        setRetiringUid((r) => (r !== undefined && r !== uid ? undefined : r));
        // A row emptied with Backspace goes once the row above holds the keyboard.
        const removing = removingRef.current;
        if (removing && removing !== uid) {
          removingRef.current = undefined;
          drafts.delete(removing);
          dispatch({ type: 'blurEdit', uid: removing, title: '' }); // a blank title deletes the row
        }
      },
      backspaceEmpty(uid) {
        if (blocked()) return;
        // Like Reminders: the empty row goes, the cursor moves to the end of the row above.
        // Same hand-off as Return: this (empty) field stays mounted and focused until the row
        // above takes focus, so first responder moves directly and the keyboard does not dip.
        const rows = latest.current.rows;
        const i = rows.findIndex((r) => r.uid === uid);
        const previous = i > 0 ? rows[i - 1].uid : undefined;
        if (!previous) {
          drafts.delete(uid);
          dispatch({ type: 'blurEdit', uid, title: '' });
          return;
        }
        removingRef.current = uid;
        drafts.set(uid, ''); // the retiring timer's fallback deletes it too
        setRetiringUid(uid);
        dispatch({ type: 'startEditing', uid: previous });
      },
      handOffToNewRow() {
        if (blocked()) return;
        // Like Return: the row being edited keeps the keyboard until the new row's field takes
        // it, instead of the keyboard dipping in between.
        const current = latest.current.state.editingUid;
        if (current) setRetiringUid(current);
      },
    }),
    [blocked, controller, dispatch, drafts, fields, latest]
  );

  return { drafts, retiringUid, editing };
}
