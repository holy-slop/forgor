import { type RefObject, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';

import type { TaskListController } from '../../data/taskListController';
import type { State, Task, VisibleRow } from '../../model';
import { createRetirement, RETIRE_FALLBACK_MS } from '../../ui/fieldRetirement';

/** The latest state and visible rows, for event handlers (kept current by the screen). */
export type LatestList = RefObject<{ state: State; rows: readonly VisibleRow[] }>;

/** What a row's title editor calls (see EditableTitle). */
export type NativeField = { blur(): Promise<void>; current?(): string | undefined };

export interface TitleEditing {
  registerField: (uid: string, field: NativeField | null, detached?: NativeField) => void;
  blocked: () => boolean;
  suspend: () => Promise<boolean>;
  resume: () => void;
  startEditing: (uid: string) => void;
  submitTitle: (uid: string, title: string) => void;
  blurTitle: (uid: string, title: string, field?: NativeField) => void;
  focusTitle: (uid: string, field?: NativeField) => void;
  /** Backspace in an empty title: discard a new draft, continue editing the previous one. */
  backspaceEmpty: (uid: string) => void;
  /** Call before the + button adds a row, so the keyboard moves straight to the new row. */
  handOffToNewRow: () => Task | undefined;
}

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
  // FX6 round 5: once the list left and this session's text was kept for Copy/Discard, the session
  // is retired for good. Every commit path (blur, Return, deadlines, unmount) goes through this
  // dispatch, so none of them can save that text, even after the list returns.
  const retired = useRef(false);
  const dispatch = useMemo(
    () => (action: Parameters<TaskListController['dispatch']>[0]) => !retired.current && controller.dispatch(action),
    [controller],
  );
  const suspended = useRef(false);
  const [fields] = useState(() => new Map<string, NativeField>());
  const [drafts] = useState(() => new Map<string, string>());
  const [deadlines] = useState(() => createRetirement({ fallbackMs: RETIRE_FALLBACK_MS }));
  useEffect(() => () => deadlines.dispose(), [deadlines]);

  const [retiring, setRetiring] = useState<{ uid: string; snapshot?: Task }>();
  const retiringUid = retiring?.uid;
  const focused = useRef<{ uid: string; field?: NativeField } | undefined>(undefined);
  const [fieldVersion, setFieldVersion] = useState(0);
  const removingRef = useRef<string | undefined>(undefined);
  const { reserved, ui: { draftUid, editingUid } } = controller.getSnapshot();
  const detachedDraft = useRef<{ uid: string; field: NativeField } | undefined>(undefined);
  useEffect(() => {
    if (detachedDraft.current?.uid !== draftUid) detachedDraft.current = undefined;
  }, [draftUid]);
  const [interrupted, setInterrupted] = useState<string>();
  if (reserved && retiringUid) {
    setInterrupted(retiringUid);
    setRetiring(undefined);
  } else if (!reserved && interrupted) {
    setInterrupted(undefined);
  }

  // A blank native read (including during detach) cannot veto a known draft title.
  const knownTitle = useMemo(() => (uid: string, value?: string) => {
    const native = value?.trim() ? value : fields.get(uid)?.current?.();
    if (native?.trim()) return native;
    const pending = detachedDraft.current;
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
    retired.current = true;
    drafts.clear();
    fields.clear();
    detachedDraft.current = undefined;
    focused.current = undefined;
    removingRef.current = undefined;
  }), [controller, fields, drafts, knownTitle]);

  // Promotion can save a prefix. A final field value belongs to the same UID
  // even after detach, but must never end the destination's edit.
  const reconcile = useMemo(() => (uid: string, title?: string) => {
    const task = controller.getSnapshot().ui.tasks[uid];
    if (task && title?.trim() && title !== task.title) {
      dispatch({ type: 'rename', uid, title });
    }
  }, [controller, dispatch]);

  // A reservation unmounts the fields. Retire now so only the destination
  // remounts with autofocus, and save any late outgoing text once writes resume.
  useEffect(() => {
    if (!reserved || !interrupted) return;
    removingRef.current = undefined;
    return () => {
      const { reserved, ui } = controller.getSnapshot();
      if (reserved || interrupted === ui.editingUid) return;
      // Pending drafts still own their blur/deadline even without a mounted view.
      const title = knownTitle(interrupted);
      if (interrupted === ui.draftUid) {
        if (title.trim()) drafts.set(interrupted, title);
        return;
      }
      reconcile(interrupted, title);
      drafts.delete(interrupted);
    };
  }, [reserved, interrupted, controller, reconcile, knownTitle, drafts]);

  // Promote before changing editors. Rename keeps the field mounted for handoff.
  const commitDraft = useMemo(() => () => {
    const uid = controller.getSnapshot().ui.draftUid;
    if (!uid) return;
    const title = knownTitle(uid);
    if (title.trim() && dispatch({ type: 'rename', uid, title })) drafts.delete(uid);
  }, [controller, dispatch, drafts, knownTitle]);

  useEffect(() => {
    // A row can miss both focus and blur, including while another field retires.
    const finish = () => {
      const ui = controller.getSnapshot().ui;
      const pending = new Set([...drafts.keys(), ui.editingUid, ui.draftUid]);
      removingRef.current = undefined;
      focused.current = undefined;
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
  }, [controller, dispatch, drafts, fields, knownTitle]);

  const waitingForRelease = reserved && draftUid !== editingUid;
  useEffect(() => {
    if (!draftUid || waitingForRelease) return;
    const field = fields.get(draftUid);
    // FX6 I2: a lazy List builds rows only near the viewport, so a draft added off screen has no
    // field yet. Keep it while it is the active edit: it focuses when its row mounts, and leaving
    // the screen discards it if blank. A detached (once mounted) draft keeps its deadline.
    if (!field && !detachedDraft.current && editingUid === draftUid && !drafts.has(draftUid)) return;
    const id = setTimeout(() => {
      const ui = controller.getSnapshot().ui;
      if (ui.draftUid !== draftUid || suspended.current || controller.getSnapshot().reserved) return;
      if (fields.get(draftUid) !== field) return;
      const active = focused.current;
      if (ui.editingUid === draftUid && active?.uid === draftUid && active.field === field) return;
      const title = knownTitle(draftUid);
      if (dispatch({ type: 'blurEdit', uid: draftUid, title })) drafts.delete(draftUid);
    }, RETIRE_FALLBACK_MS);
    return () => clearTimeout(id);
  }, [controller, dispatch, draftUid, drafts, editingUid, fields, fieldVersion, knownTitle, waitingForRelease]);

  useEffect(() => {
    if (!retiringUid) return;
    deadlines.retire(retiringUid, uid => {
      if (suspended.current || controller.getSnapshot().reserved) return;
      if (removingRef.current === uid) removingRef.current = undefined;
      const draft = drafts.get(uid);
      // A detached draft has its own deadline, which may have just restarted.
      if (draft !== undefined && controller.getSnapshot().ui.draftUid !== uid) {
        drafts.delete(uid);
        dispatch({ type: 'blurEdit', uid, title: draft });
      }
      setRetiring(undefined);
    });
    return () => deadlines.cancel(retiringUid);
  }, [controller, retiringUid, drafts, dispatch, deadlines]);

  const blocked = useMemo(() => () => {
    const snap = controller.getSnapshot();
    return retired.current || suspended.current || snap.reserved || snap.readOnly;
  }, [controller]);

  const finishRemoval = useMemo(() => () => {
    const uid = removingRef.current;
    if (!uid) return;
    removingRef.current = undefined;
    if (!controller.getSnapshot().ui.tasks[uid]) return;
    const title = knownTitle(uid);
    if (dispatch({ type: 'blurEdit', uid, title })) drafts.delete(uid);
  }, [controller, dispatch, drafts, knownTitle]);

  const editing: TitleEditing = useMemo(
    () => ({
      registerField(uid, field, detached) {
        const previous = fields.get(uid);
        if (detached && previous !== detached) {
          if (!blocked()) reconcile(uid, detached.current?.());
          return;
        }
        const ui = controller.getSnapshot().ui;
        if (previous && uid !== ui.editingUid && uid !== ui.draftUid) {
          if (!blocked()) reconcile(uid, previous.current?.());
          else if (controller.getSnapshot().reserved) drafts.set(uid, knownTitle(uid));
        }
        if (focused.current?.uid === uid) focused.current = undefined;
        if (controller.getSnapshot().ui.draftUid === uid) {
          if (previous) {
            drafts.set(uid, knownTitle(uid));
            if (controller.getSnapshot().reserved && uid !== ui.editingUid) {
              detachedDraft.current = { uid, field: previous };
            }
          }
          // Ref changes can leave both controller UIDs unchanged (e.g. collapsing a parent).
          setFieldVersion(v => v + 1);
        }
        if (field) fields.set(uid, field);
        else fields.delete(uid);
      },
      blocked,
      async suspend() {
        if (suspended.current || controller.getSnapshot().reserved) return false;
        suspended.current = true;
        removingRef.current = undefined;
        for (const [uid, field] of fields) {
          const title = controller.getSnapshot().ui.draftUid === uid ? knownTitle(uid) : field.current?.();
          if (title !== undefined) drafts.set(uid, title);
        }
        const blurs = Array.from(fields.values(), field => field.blur());
        setRetiring(undefined);
        await Promise.allSettled(blurs);
        // A refresh can remove rows while native fields resign focus.
        const { editingUid, tasks, draftUid } = controller.getSnapshot().ui;
        if (draftUid && !drafts.has(draftUid)) drafts.set(draftUid, '');
        for (const uid of drafts.keys()) {
          if (!tasks[uid]) drafts.delete(uid);
        }
        if (editingUid && !drafts.has(editingUid) && tasks[editingUid]) {
          drafts.set(editingUid, tasks[editingUid].title);
        }
        for (const [uid, title] of drafts) {
          const final = uid === draftUid ? knownTitle(uid, title) : title;
          if (!dispatch({ type: 'blurEdit', uid, title: final })) {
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
        const { editingUid: prev } = controller.getSnapshot().ui;
        if (prev !== uid) commitDraft();
        if (prev && prev !== uid) setRetiring({ uid: prev });
        dispatch({ type: 'startEditing', uid });
      },
      submitTitle(uid, title) {
        if (blocked()) return;
        if (controller.getSnapshot().ui.draftUid === uid) title = knownTitle(uid, title);
        else commitDraft();
        drafts.delete(uid);
        if (title.trim() !== '') setRetiring({ uid });
        dispatch({ type: 'submitEdit', uid, title });
      },
      blurTitle(uid, title, field) {
        if (blocked()) return;
        if (field && fields.get(uid) !== field) {
          const ui = controller.getSnapshot().ui;
          if (uid === ui.draftUid && uid !== ui.editingUid && detachedDraft.current?.field === field) {
            const final = knownTitle(uid, title);
            if (final.trim() && dispatch({ type: 'blurEdit', uid, title: final })) drafts.delete(uid);
          } else reconcile(uid, title);
          return;
        }
        // With Backspace UIKit may report blur before the destination is focused.
        if (removingRef.current === uid) {
          if (title.trim()) drafts.set(uid, title);
          return;
        }
        const ui = controller.getSnapshot().ui;
        if (!ui.tasks[uid]) return;
        if (ui.draftUid === uid) title = knownTitle(uid, title);
        drafts.delete(uid);
        setRetiring(r => r?.uid === uid ? undefined : r);
        if (uid !== ui.editingUid && uid !== ui.draftUid) reconcile(uid, title);
        else dispatch({ type: 'blurEdit', uid, title });
      },
      focusTitle(uid, field) {
        if (blocked()) return;
        const { draftUid, editingUid } = controller.getSnapshot().ui;
        // The destination and mounted handle together identify this handoff.
        if (uid !== editingUid || (field && fields.get(uid) !== field)) return;
        focused.current = { uid, field: fields.get(uid) };
        for (const outgoing of fields.keys()) {
          if (outgoing === uid || outgoing === draftUid) continue;
          reconcile(outgoing, knownTitle(outgoing));
          drafts.delete(outgoing);
        }
        // A detached draft recovers independently of the current handoff.
        if (draftUid && draftUid !== uid && !removingRef.current && detachedDraft.current?.uid !== draftUid) {
          // Destination focus can beat both the last change and outgoing blur.
          // Keep the editor mounted for blur or the deadline if no read is available.
          const native = fields.get(draftUid)?.current?.();
          const title = native?.trim() ? native : drafts.get(draftUid);
          if (native === undefined && !title?.trim()) return;
          if (dispatch({ type: 'blurEdit', uid: draftUid, title: title ?? '' })) drafts.delete(draftUid);
        }
        setRetiring(undefined);
        finishRemoval();
      },
      backspaceEmpty(uid) {
        if (blocked()) return;
        // Like Reminders: an empty draft goes, the cursor moves to the end of the row above.
        // Same hand-off as Return: this (empty) field stays mounted and focused until the row
        // above takes focus, so first responder moves directly and the keyboard does not dip.
        commitDraft();
        // A retiring editor can still be visible after its draft has gone.
        const { tasks } = controller.getSnapshot().ui;
        const rows = latest.current.rows.filter(row => tasks[row.uid]);
        const i = rows.findIndex((r) => r.uid === uid);
        const previous = i > 0 ? rows[i - 1].uid : undefined;
        if (!previous) {
          drafts.delete(uid);
          dispatch({ type: 'blurEdit', uid, title: '' });
          return;
        }
        removingRef.current = uid;
        drafts.set(uid, '');
        setRetiring({ uid });
        dispatch({ type: 'startEditing', uid: previous });
      },
      handOffToNewRow() {
        if (blocked()) return;
        commitDraft();
        if (removingRef.current) {
          // Remove the blank from the model so + gets a fresh UID. Keep its
          // keyed editor in the view until focus or the retirement deadline.
          const uid = removingRef.current;
          const { draftUid, tasks } = controller.getSnapshot().ui;
          finishRemoval();
          if (uid === draftUid && !controller.getSnapshot().ui.tasks[uid]) {
            setRetiring({ uid, snapshot: tasks[uid] });
            return tasks[uid];
          }
          return;
        }
        const { editingUid, draftUid } = controller.getSnapshot().ui;
        if (editingUid && !draftUid) setRetiring({ uid: editingUid });
      },
    }),
    [blocked, controller, dispatch, drafts, fields, latest, finishRemoval, knownTitle, commitDraft, reconcile]
  );

  return { drafts, retiringUid, retiring: retiring?.snapshot, editing };
}
