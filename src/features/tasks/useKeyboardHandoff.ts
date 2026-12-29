import { useEffect, useMemo, useRef, useState } from 'react';

import type { Task, VisibleRow } from '../../model';
import type { ListSource } from '../sources';
import type { EditedRow, LatestList, TitleEditing } from './handoffTypes';
import { useCommitOnLeave, useTypedTitles } from './useTypedTitles';
import { createRetirement, RETIRE_FALLBACK_MS } from '../../ui/fieldRetirement';

export type { LatestList, NativeField, TitleEditing } from './handoffTypes';

/** The rows with a new one below `uid` and its subtasks, where Return puts it. */
function withRowAfter(rows: readonly VisibleRow[], uid: string, task: Task) {
  const at = rows.findIndex(row => row.uid === uid);
  if (at < 0) return rows;
  const { depth } = rows[at];
  let end = at + 1;
  while (end < rows.length && rows[end].depth > depth) end++;
  return rows.toSpliced(end, 0, { uid: task.uid, task, depth, hasChildren: false, isCollapsed: false });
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
 * reopen with a row in edit mode (the list's session outlives the screen).
 */
export function useKeyboardHandoff(controller: ListSource, latestRef: LatestList) {
  const suspended = useRef(false);
  const { fields, drafts, focusedRef, removingRef, knownTitle } = useTypedTitles(controller);
  const [deadlines] = useState(() => createRetirement({ fallbackMs: RETIRE_FALLBACK_MS }));
  useEffect(() => () => deadlines.dispose(), [deadlines]);

  const [retiring, setRetiring] = useState<{ uid: string; snapshot?: Task }>();
  const retiringUid = retiring?.uid;
  const [fieldVersion, setFieldVersion] = useState(0);
  const { draftUid, editingUid } = controller.getSnapshot().ui;

  // Promotion can save a prefix. A final field value belongs to the same UID
  // even after detach, but must never end the destination's edit.
  const reconcile = useMemo(() => (uid: string, title?: string) => {
    const task = controller.getSnapshot().ui.tasks[uid];
    if (task && title?.trim() && title !== task.title) {
      controller.dispatch({ type: 'rename', uid, title });
    }
  }, [controller]);

  // Promote before changing editors. Rename keeps the field mounted for handoff.
  const commitDraft = useMemo(() => () => {
    const uid = controller.getSnapshot().ui.draftUid;
    if (!uid) return;
    const title = knownTitle(uid);
    if (title.trim() && controller.dispatch({ type: 'rename', uid, title })) drafts.delete(uid);
  }, [controller, drafts, knownTitle]);

  useCommitOnLeave({ controller, drafts, fields, knownTitle, removingRef, focusedRef, setRetiring });

  useEffect(() => {
    if (!draftUid) return;
    const field = fields.get(draftUid);
    // FX6 I2: a lazy List builds rows only near the viewport, so a draft added off screen has no
    // field yet. Keep it while it is the active edit: it focuses when its row mounts, and leaving
    // the screen discards it if blank. A once-mounted draft has its text mirrored and keeps its deadline.
    if (!field && editingUid === draftUid && !drafts.has(draftUid)) return;
    const id = setTimeout(() => {
      const ui = controller.getSnapshot().ui;
      if (ui.draftUid !== draftUid || suspended.current) return;
      if (fields.get(draftUid) !== field) return;
      const active = focusedRef.current;
      if (ui.editingUid === draftUid && active?.uid === draftUid && active.field === field) return;
      const title = knownTitle(draftUid);
      if (controller.dispatch({ type: 'blurEdit', uid: draftUid, title })) drafts.delete(draftUid);
    }, RETIRE_FALLBACK_MS);
    return () => clearTimeout(id);
  }, [controller, draftUid, drafts, editingUid, fields, fieldVersion, knownTitle, focusedRef]);

  useEffect(() => {
    if (!retiringUid) return;
    deadlines.retire(retiringUid, uid => {
      if (suspended.current) return;
      if (removingRef.current === uid) removingRef.current = undefined;
      const draft = drafts.get(uid);
      // A detached draft has its own deadline, which may have just restarted.
      if (draft !== undefined && controller.getSnapshot().ui.draftUid !== uid) {
        drafts.delete(uid);
        controller.dispatch({ type: 'blurEdit', uid, title: draft });
      }
      setRetiring(undefined);
    });
    return () => deadlines.cancel(retiringUid);
  }, [controller, retiringUid, drafts, deadlines, removingRef]);

  const blocked = useMemo(() => () => suspended.current || controller.getSnapshot().readOnly, [controller]);

  const finishRemoval = useMemo(() => () => {
    const uid = removingRef.current;
    if (!uid) return;
    removingRef.current = undefined;
    if (!controller.getSnapshot().ui.tasks[uid]) return;
    const title = knownTitle(uid);
    if (controller.dispatch({ type: 'blurEdit', uid, title })) drafts.delete(uid);
  }, [controller, drafts, knownTitle, removingRef]);

  const edited = useMemo(() => (): EditedRow | undefined => {
    const { editingUid: uid, tasks } = controller.getSnapshot().ui;
    return uid && tasks[uid] ? { uid, title: drafts.get(uid) ?? tasks[uid].title } : undefined;
  }, [controller, drafts]);

  const editing: TitleEditing = useMemo(
    () => ({
      registerField(uid, field, detached) {
        const previous = fields.get(uid);
        if (detached && previous !== detached) {
          if (!blocked()) reconcile(uid, detached.current?.());
          return;
        }
        const ui = controller.getSnapshot().ui;
        if (previous && uid !== ui.editingUid && uid !== ui.draftUid && !blocked()) reconcile(uid, previous.current?.());
        if (focusedRef.current?.uid === uid) focusedRef.current = undefined;
        if (controller.getSnapshot().ui.draftUid === uid) {
          if (previous) drafts.set(uid, knownTitle(uid));
          // Ref changes can leave both session UIDs unchanged (e.g. collapsing a parent).
          setFieldVersion(v => v + 1);
        }
        if (field) fields.set(uid, field);
        else fields.delete(uid);
      },
      blocked,
      async suspend() {
        if (suspended.current) return false;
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
          if (!controller.dispatch({ type: 'blurEdit', uid, title: final })) {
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
        controller.dispatch({ type: 'startEditing', uid });
      },
      submitTitle(uid, title) {
        if (blocked()) return undefined;
        const isKnown = uid in controller.getSnapshot().ui.tasks;
        if (controller.getSnapshot().ui.draftUid === uid) title = knownTitle(uid, title);
        else commitDraft();
        drafts.delete(uid);
        if (title.trim() !== '') setRetiring({ uid });
        controller.dispatch({ type: 'submitEdit', uid, title });
        const next = isKnown ? edited() : undefined;
        // A Backspace in the new row can come before the screen has rendered it.
        if (next && next.uid !== uid) {
          const { rows } = latestRef.current;
          latestRef.current = { ...latestRef.current, rows: withRowAfter(rows, uid, controller.getSnapshot().ui.tasks[next.uid]) };
        }
        return next;
      },
      blurTitle(uid, title, field) {
        if (blocked()) return;
        if (field && fields.get(uid) !== field) {
          reconcile(uid, title);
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
        else controller.dispatch({ type: 'blurEdit', uid, title });
      },
      focusTitle(uid, field) {
        if (blocked()) return;
        const { draftUid, editingUid } = controller.getSnapshot().ui;
        // The destination and mounted handle together identify this handoff.
        if (uid !== editingUid || (field && fields.get(uid) !== field)) return;
        focusedRef.current = { uid, field: fields.get(uid) };
        for (const outgoing of fields.keys()) {
          if (outgoing === uid || outgoing === draftUid) continue;
          reconcile(outgoing, knownTitle(outgoing));
          drafts.delete(outgoing);
        }
        if (draftUid && draftUid !== uid && !removingRef.current) {
          // Destination focus can beat both the last change and outgoing blur.
          // Keep the editor mounted for blur or the deadline if no read is available.
          const native = fields.get(draftUid)?.current?.();
          const title = native?.trim() ? native : drafts.get(draftUid);
          if (native === undefined && !title?.trim()) return;
          if (controller.dispatch({ type: 'blurEdit', uid: draftUid, title: title ?? '' })) drafts.delete(draftUid);
        }
        setRetiring(undefined);
        finishRemoval();
      },
      backspaceEmpty(uid) {
        if (blocked()) return undefined;
        // Like Reminders: an empty draft goes, the cursor moves to the end of the row above.
        // Same hand-off as Return: this (empty) field stays mounted and focused until the row
        // above takes focus, so first responder moves directly and the keyboard does not dip.
        commitDraft();
        // A retiring editor can still be visible after its draft has gone.
        const { tasks } = controller.getSnapshot().ui;
        const rows = latestRef.current.rows.filter(row => tasks[row.uid]);
        const i = rows.findIndex((r) => r.uid === uid);
        const previous = i > 0 ? rows[i - 1].uid : undefined;
        if (!previous) {
          drafts.delete(uid);
          controller.dispatch({ type: 'blurEdit', uid, title: '' });
          return edited();
        }
        removingRef.current = uid;
        drafts.set(uid, '');
        setRetiring({ uid });
        controller.dispatch({ type: 'startEditing', uid: previous });
        return edited();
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
    [blocked, controller, drafts, fields, latestRef, finishRemoval, knownTitle, commitDraft, reconcile, edited, focusedRef, removingRef]
  );

  return { drafts, retiringUid, retiring: retiring?.snapshot, editing };
}
