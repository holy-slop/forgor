import { useEffect, useMemo, useRef, useState } from 'react';
import { Platform } from 'react-native';

import type { Task } from '../../model';
import type { EditedRow, LatestList, TitleEditing, TitleSource } from './handoffTypes';
import { useCommitOnLeave, useTypedTitles } from './useTypedTitles';
import { createRetirement, RETIRE_FALLBACK_MS } from '../../ui/fieldRetirement';

export type { LatestList, NativeField, TitleEditing } from './handoffTypes';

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
export function useKeyboardHandoff(controller: TitleSource, latest: LatestList, { onSave, keepsStored = false }: {
  /** Android is about to store the titles being typed while editing goes on. */
  onSave?: () => void;
  /** Backspace deletes no stored row: a card is only deleted after a question. */
  keepsStored?: boolean;
} = {}) {
  const suspended = useRef(false);
  const { fields, drafts, fresh, seenRef, doomed, canDelete, focusedRef, removingRef, knownTitle, isNew, endEdit } = useTypedTitles(controller);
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

  const finish = useCommitOnLeave({ controller, drafts, fields, fresh, seenRef, knownTitle, isNew, endEdit, removingRef, focusedRef, setRetiring, onSave });

  useEffect(() => {
    if (!draftUid) return;
    const field = fields.get(draftUid);
    // FX6 I2: a lazy List shows rows only near the viewport, so a draft added off screen has no
    // field yet. Keep it while it is the active edit: it focuses when its row appears, and leaving
    // the screen discards it if blank. Once detached, a draft has its text mirrored and keeps its deadline.
    if (!field && editingUid === draftUid && !drafts.has(draftUid)) return;
    const isWaiting = () => {
      const ui = controller.getSnapshot().ui;
      if (ui.draftUid !== draftUid || suspended.current) return false;
      if (fields.get(draftUid) !== field) return false;
      const active = focusedRef.current;
      return !(ui.editingUid === draftUid && active?.uid === draftUid && active.field === field);
    };
    const end = () => {
      if (!isWaiting()) return;
      const title = knownTitle(draftUid);
      if (endEdit('blurEdit', draftUid, title)) drafts.delete(draftUid);
    };
    let isOver = false;
    let id = setTimeout(async () => {
      if (!isWaiting()) return;
      if (Platform.OS !== 'ios' || !field || knownTitle(draftUid).trim()) return end();
      // On a busy device the field can have the focus although JS hasn't heard of it, and UIKit crashes the app if the
      // row goes then. So it gives the focus back first, and has the same time again for that: `blur` only asks for
      // it. If the focus is reported meanwhile, so is the blur, which ends the edit.
      await field.blur().catch(() => {});
      if (!isOver) id = setTimeout(end, RETIRE_FALLBACK_MS);
    }, RETIRE_FALLBACK_MS);
    return () => {
      isOver = true;
      clearTimeout(id);
    };
  }, [controller, draftUid, drafts, editingUid, endEdit, fields, fieldVersion, knownTitle, focusedRef]);

  useEffect(() => {
    if (!retiringUid) return;
    deadlines.retire(retiringUid, uid => {
      if (suspended.current) return;
      if (removingRef.current === uid) removingRef.current = undefined;
      const draft = drafts.get(uid);
      // A detached draft has its own deadline, which may have just restarted.
      if (draft !== undefined && controller.getSnapshot().ui.draftUid !== uid) {
        drafts.delete(uid);
        endEdit('blurEdit', uid, draft);
      }
      setRetiring(undefined);
    });
    return () => deadlines.cancel(retiringUid);
  }, [controller, retiringUid, drafts, deadlines, endEdit, removingRef]);

  const blocked = useMemo(() => () => suspended.current || controller.getSnapshot().readOnly, [controller]);

  const finishRemoval = useMemo(() => () => {
    const uid = removingRef.current;
    if (!uid) return;
    removingRef.current = undefined;
    if (!controller.getSnapshot().ui.tasks[uid]) return;
    const title = knownTitle(uid);
    if (endEdit('blurEdit', uid, title)) drafts.delete(uid);
  }, [controller, drafts, endEdit, knownTitle, removingRef]);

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
          const title = isNew(uid) ? knownTitle(uid) : field.current?.();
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
          const final = isNew(uid) ? knownTitle(uid, title) : title;
          if (!endEdit('blurEdit', uid, final)) {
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
      unsaved(stored) {
        for (const field of [...fields.values()]) field.settle?.();
        const { editingUid, draftUid } = controller.getSnapshot().ui;
        const typed = [...new Set([...drafts.keys(), editingUid, draftUid])].flatMap(uid => {
          const title = uid === undefined ? '' : knownTitle(uid).trim();
          return title && title !== stored[uid!]?.title.trim() ? [title] : [];
        });
        return typed.join('\n');
      },
      abandon() {
        suspended.current = false;
        removingRef.current = undefined;
        focusedRef.current = undefined;
        drafts.clear();
        fresh.clear();
        doomed.clear();
        setRetiring(undefined);
        const { editingUid, draftUid } = controller.getSnapshot().ui;
        if (editingUid !== undefined || draftUid !== undefined) controller.dispatch({ type: 'stopEditing' });
      },
      startEditing(uid) {
        if (blocked()) return;
        const { editingUid: prev } = controller.getSnapshot().ui;
        if (prev !== uid) commitDraft();
        if (prev && prev !== uid) setRetiring({ uid: prev });
        controller.dispatch({ type: 'startEditing', uid });
      },
      submitTitle(uid, title, orAdd) {
        if (blocked()) return undefined;
        const isKnown = uid in controller.getSnapshot().ui.tasks;
        if (!isKnown && orAdd && title.trim()) {
          commitDraft();
          drafts.delete(uid);
          // Otherwise a blank row that Backspace has just left would be taken for the new one, and then go.
          finishRemoval();
          controller.dispatch({ type: 'addAtEnd' });
          return edited();
        }
        if (isNew(uid)) title = knownTitle(uid, title);
        else commitDraft();
        drafts.delete(uid);
        // A row between others that were pasted has no field: the one that has the focus goes on waiting.
        const hasField = fields.has(uid);
        if (title.trim() !== '') setRetiring(now => hasField || !now ? { uid } : now);
        endEdit('submitEdit', uid, title);
        return isKnown ? edited() : undefined;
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
        if (isNew(uid)) title = knownTitle(uid, title);
        drafts.delete(uid);
        setRetiring(r => r?.uid === uid ? undefined : r);
        if (uid !== ui.editingUid && !isNew(uid)) reconcile(uid, title);
        else endEdit('blurEdit', uid, title);
      },
      focusTitle(uid, field) {
        if (blocked()) return;
        const { draftUid, editingUid } = controller.getSnapshot().ui;
        // The destination and mounted handle together identify this handoff.
        if (uid !== editingUid || (field && fields.get(uid) !== field)) return;
        focusedRef.current = { uid, field: fields.get(uid) };
        if (seenRef.current?.uid !== uid) seenRef.current = { uid, title: controller.getSnapshot().ui.tasks[uid]?.title ?? '' };
        for (const outgoing of [...fresh.keys()]) {
          if (outgoing !== uid && outgoing !== removingRef.current && endEdit('blurEdit', outgoing, knownTitle(outgoing))) drafts.delete(outgoing);
        }
        for (const outgoing of fields.keys()) {
          if (outgoing === uid || isNew(outgoing)) continue;
          reconcile(outgoing, knownTitle(outgoing));
          drafts.delete(outgoing);
        }
        if (draftUid && draftUid !== uid && !removingRef.current) {
          // Destination focus can beat both the last change and outgoing blur.
          // Keep the editor mounted for blur or the deadline if no read is available.
          const native = fields.get(draftUid)?.current?.();
          const title = native?.trim() ? native : drafts.get(draftUid);
          if (native === undefined && !title?.trim()) return;
          if (endEdit('blurEdit', draftUid, title ?? '')) drafts.delete(draftUid);
        }
        setRetiring(undefined);
        finishRemoval();
      },
      hasStored(uid, title) {
        if (seenRef.current?.uid === uid) seenRef.current = { uid, title };
      },
      backspaceEmpty(uid, to, isHeld) {
        if (blocked()) return undefined;
        const stored = isNew(uid) || keepsStored ? undefined : controller.getSnapshot().ui.tasks[uid];
        if (stored?.title.trim()) {
          const hasSubtasks = Object.values(controller.getSnapshot().ui.tasks).some(task => task.parentUid === uid);
          if (isHeld || (to === undefined && hasSubtasks)) return edited();
          // Renamed elsewhere meanwhile: it stays, for the user to see.
          if (seenRef.current?.uid === uid && canDelete(uid, seenRef.current.title)) doomed.set(uid, stored.title);
        }
        // Like Reminders: an empty row goes, the cursor moves to the end of the row above.
        // Same hand-off as Return: this (empty) field stays mounted and focused until the row
        // above takes focus, so first responder moves directly and the keyboard does not dip.
        commitDraft();
        // A retiring editor can still be visible after its draft has gone.
        const { tasks } = controller.getSnapshot().ui;
        const rows = latest.current.rows.filter(row => tasks[row.uid]);
        const i = rows.findIndex((r) => r.uid === uid);
        const previous = to !== undefined && tasks[to] ? to : i > 0 ? rows[i - 1].uid : undefined;
        if (!previous) {
          drafts.delete(uid);
          endEdit('blurEdit', uid, '');
          return edited();
        }
        if (tasks[uid]) {
          removingRef.current = uid;
          drafts.set(uid, '');
          setRetiring({ uid });
        } else drafts.delete(uid);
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
          const { tasks } = controller.getSnapshot().ui;
          finishRemoval();
          if (tasks[uid] && !controller.getSnapshot().ui.tasks[uid]) {
            setRetiring({ uid, snapshot: tasks[uid] });
            return tasks[uid];
          }
          return;
        }
        const { editingUid, draftUid } = controller.getSnapshot().ui;
        if (editingUid && !draftUid) setRetiring({ uid: editingUid });
      },
    }),
    [blocked, controller, drafts, fields, fresh, seenRef, doomed, canDelete, keepsStored, latest, finishRemoval, knownTitle, isNew, endEdit, commitDraft, reconcile, edited, focusedRef, removingRef]
  );

  return { drafts, fresh, retiringUid, retiring: retiring?.snapshot, editing, finish };
}
