import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { childrenOf, tagIndex } from '../../../model';
import { useTagColor } from '../../../ui/TagColorContext';
import { listColor } from '../../../ui/shownColor';
import { LIST_UNAVAILABLE } from '../listLogic';
import { tagOptions, type TaskDraft } from './draft';
import { DetailsSession, frameDirty, type DetailsEnv, type DetailsTarget } from './session';
import { useRecentTags } from './useRecentTags';

export interface TaskDetailsProps {
  env: DetailsEnv;
  target: DetailsTarget | null;
  onClose: () => void;
  /**
   * The task's list is gone (deleted): the sheet closes itself (its draft can't be saved) and
   * reports why, for the screen to show.
   */
  onUnavailable?: (message: string) => void;
}

/** One presentation of the details sheet: its draft, what the form shows, and what its controls do. */
export function useTaskDetails({ env, target, onUnavailable }: Omit<TaskDetailsProps, 'onClose'> & { target: DetailsTarget }) {
  const [presented, setPresented] = useState(true);
  const [session] = useState(() => new DetailsSession(env, target, () => setPresented(false)));
  const f = useSyncExternalStore(session.subscribe, session.snapshot);
  const { account, meta } = env;
  const recentTags = useRecentTags(meta);
  const tagColor = useTagColor();
  const lists = useSyncExternalStore(account.subscribe, () => account.lists());
  const tasks = useSyncExternalStore(account.subscribe, () => account.tasks());
  const knownTags = tagIndex(tasks);
  const source = account.listSource(f.owner);
  const snap = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const { uid, chosen, draft, retry } = f;
  const locked = f.busy;
  const available = lists.some(l => l.id === f.owner);
  const disabledForm = locked || snap.readOnly || !!retry || !available;
  const accent = listColor(lists.find(l => l.id === chosen)?.color);
  // Native events can arrive after a child has replaced the displayed form.
  const active = () => session.snapshot().uid === uid;
  const patch = (change: Partial<TaskDraft>) => { if (active()) session.patch(change); };
  const cancel = () => { if (active()) session.cancel(); };

  // W8g I1: dismiss, once, when the owning list is deleted.
  const reported = useRef(false);
  useEffect(() => {
    if (available || reported.current) return;
    reported.current = true;
    setPresented(false);
    onUnavailable?.(LIST_UNAVAILABLE);
  }, [available, onUnavailable]);

  const missing = !draft || (!snap.ui.tasks[uid] && !retry);
  const dirty = !missing && frameDirty(f);
  /** As of the last event, which may not have been drawn yet. */
  const latest = () => active() ? session.snapshot() : f;

  return {
    presented, uid, chosen, lists, accent, locked, dirty, isDirty: () => !missing && frameDirty(latest()), cancel, patch, nested: f.nested, readOnly: snap.readOnly,
    /** What the form shows; undefined when the reminder is gone. */
    draft: missing ? undefined : draft,
    /** The draft as of the last event, for an edit that builds on it. */
    latestDraft: () => latest().draft,
    done: () => { if (active()) void session.done(); },
    doneDisabled: missing || locked || snap.readOnly || !available,
    formDisabled: missing ? locked : disabledForm,
    /** The props of the `NoticeAlert`. */
    notice: {
      message: f.message, eventKey: String(f.messageId ?? 'none'), onDismiss: (key: string) => session.clearMessage(Number(key)),
    },
    /** What the tag combobox lists. */
    tags: {
      options: (typed: string) => tagOptions({ known: knownTags, recent: recentTags, applied: draft?.tags ?? [], typed }),
      known: [...recentTags, ...knownTags.map((e) => e.tag)],
      color: tagColor,
    },
    subtasks: childrenOf(snap.ui.tasks, uid),
    openSubtask: (child: string) => { if (active()) session.open(child); },
    /** Return in Add Subtask. */
    addSubtask: (title: string) => { if (active()) session.addSubtask(title); },
    chooseList: (listId: string) => { if (active()) session.choose(listId); },
  };
}
