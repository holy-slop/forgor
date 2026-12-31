import type { LocalMeta } from '../../../data/local';
import type { AccountSource } from '../../sources';
import { applyDraft, draftFromTask, isDraftDirty, type TaskDraft } from './draft';
import { tagKey } from '../../../model';

export interface DetailsEnv {
  account: AccountSource;
  /** Records the tags added on Done as recently used (the tag combobox lists them first). */
  meta: LocalMeta;
}

export interface DetailsTarget {
  listId: string;
  uid: string;
}

interface Frame extends DetailsTarget {
  owner: string;
  chosen: string;
  draft?: TaskDraft;
  busy: boolean;
  /** A move to `chosen` is unfinished: only Done (retry) and Cancel are allowed. */
  retry?: 'move';
  message?: string;
  /** Identity of `message`: pass it to `clearMessage` so only the shown message is acknowledged. */
  messageId?: number;
  nested: boolean;
}

/**
 * The frame has something Cancel would throw away: draft edits, another chosen list, or a move
 * that is still unfinished (Done retries it), even once the task itself has reached the chosen list.
 */
export function frameDirty({ draft, chosen, owner, retry }: Pick<Frame, 'draft' | 'chosen' | 'owner' | 'retry'>): boolean {
  return !!draft && (isDraftDirty(draft) || chosen !== owner || !!retry);
}

/** One presentation. Synchronous guards also cover events queued before SwiftUI disables controls. */
export class DetailsSession {
  private current: Frame;
  private parents: Frame[] = [];
  private closed = false;
  private messages = 0;
  private listeners = new Set<() => void>();

  constructor(private env: DetailsEnv, target: DetailsTarget, private close: () => void) {
    this.current = this.frame(target);
  }

  private frame({ listId, uid }: DetailsTarget): Frame {
    const task = this.env.account.task(listId, uid);
    return {
      uid, listId, owner: listId, chosen: listId, draft: task && draftFromTask(task),
      busy: false, nested: !!this.parents.length,
    };
  }

  snapshot = () => this.current;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private update(change: Partial<Frame>) {
    if ('message' in change) change = { ...change, messageId: change.message === undefined ? undefined : ++this.messages };
    this.current = { ...this.current, ...change };
    this.listeners.forEach(listener => listener());
  }

  private get controller() { return this.env.account.listSource(this.current.owner); }
  private get locked() {
    return this.closed || this.current.busy;
  }
  private get editable() {
    return !this.locked && !this.current.retry && !this.controller.getSnapshot().readOnly;
  }

  /** The message with this id (default: the current one) was seen. A stale id clears nothing. */
  clearMessage = (id = this.current.messageId) => {
    if (id === this.current.messageId) this.update({ message: undefined });
  };

  patch(change: Partial<TaskDraft>) {
    const { draft } = this.current;
    if (!this.editable || !draft) return;
    const next = { ...draft, ...change };
    if (draft.due && !next.due) next.recurrence = undefined;
    this.update({ draft: next });
  }

  /**
   * Return in Add Subtask. Adds to the current draft, because the next one can come before a render.
   * The field reports edits only, not that Return emptied it.
   */
  addSubtask(title: string) {
    const { draft } = this.current;
    if (draft) this.patch({ newSubtasks: [...draft.newSubtasks, title], typedSubtask: '' });
  }

  /** The list the task is saved to on Done. */
  choose(chosen: string) {
    if (this.editable && chosen !== this.current.chosen) this.update({ chosen });
  }

  open(uid: string) {
    if (!this.editable) return;
    const listId = this.current.owner;
    if (this.env.account.task(listId, uid)?.parentUid !== this.current.uid) return;
    this.parents.push(this.current);
    this.current = this.frame({ listId, uid });
    this.update({});
  }

  cancel = () => {
    if (!this.locked) this.finish();
  };

  private finish() {
    const parent = this.parents.pop();
    if (parent) {
      this.current = parent;
      this.update({});
    } else {
      this.closed = true;
      this.close();
    }
  }

  /** Best effort: a failed write only loses the recency hint. */
  private noteTags(draft: TaskDraft) {
    const before = new Set(draft.original.tags.map(tagKey));
    const added = draft.tags.filter(t => !before.has(tagKey(t)));
    if (added.length) this.env.meta.noteTagsUsed(added).catch(() => {});
  }

  async done() {
    const f = this.current;
    const { account } = this.env;
    const { uid, listId, chosen, draft, retry } = f;
    if (this.locked || this.controller.getSnapshot().readOnly || !draft) return;
    this.update({ busy: true, message: undefined });
    try {
      if (!retry) {
        const controller = this.controller;
        const tasks = controller.getSnapshot().ui.tasks;
        if (!tasks[uid]) return;
        const next = applyDraft(tasks, uid, draft, new Date().toISOString());
        if (next !== tasks && !controller.dispatch({ type: 'setTasks', tasks: next })) {
          this.update({ message: controller.getSnapshot().notice ?? 'Your changes could not be saved.' });
          controller.clearNotice();
          return;
        }
        if (next !== tasks) this.noteTags(draft);
        // Native fields keep their displayed text if the move fails.
        // Compare future edits against that text and consume already-created children.
        const { title, notes, url } = draft;
        this.update({ draft: draftFromTask({ ...next[uid], title, notes, url }) });
      }
      if (chosen !== listId) {
        // Until the move completes, Done retries it (the edits above are not applied twice).
        this.update({ retry: 'move' });
        let moved: string;
        try {
          ({ uid: moved } = await account.moveTask(listId, uid, chosen));
        } catch (e) {
          this.update({ message: e instanceof Error && e.message ? e.message : 'The reminder could not be moved. Tap Done to try again.' });
          return;
        }
        // A uid the chosen list already had was reminted there.
        this.update({ owner: chosen, uid: moved, retry: undefined });
      }
      this.finish();
    } catch {
      this.update({ message: 'Your changes could not be saved. Tap Done to retry.' });
    } finally {
      if (!this.closed && this.current.busy) this.update({ busy: false });
    }
  }
}
