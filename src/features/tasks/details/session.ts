import type { AccountStore } from '../../../data/accountStore';
import type { LocalMeta } from '../../../data/local';
import { applyDraft, draftFromTask, isDraftDirty, type TaskDraft } from './draft';
import { tagKey } from '../../../model';

export interface DetailsEnv {
  store: AccountStore;
  /** Records the tags added on Done as recently used (the tag combobox lists them first). */
  meta: LocalMeta;
}

export interface DetailsTarget {
  listUrl: string;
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

  private frame({ listUrl, uid }: DetailsTarget): Frame {
    const task = this.env.store.task(listUrl, uid);
    return {
      uid, listUrl, owner: listUrl, chosen: listUrl, draft: task && draftFromTask(task),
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

  private get controller() { return this.env.store.controllerFor(this.current.owner); }
  private get locked() {
    return this.closed || this.current.busy || this.env.store.getSnapshot().moving || this.controller.getSnapshot().reserved;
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

  /** The list the task is saved to on Done. */
  choose(chosen: string) {
    if (this.editable && chosen !== this.current.chosen) this.update({ chosen });
  }

  open(uid: string) {
    if (!this.editable) return;
    const listUrl = this.current.owner;
    if (this.env.store.task(listUrl, uid)?.parentUid !== this.current.uid) return;
    this.parents.push(this.current);
    this.current = this.frame({ listUrl, uid });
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
    const { store } = this.env;
    const { uid, listUrl, chosen, draft, retry } = f;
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
      if (chosen !== listUrl) {
        // Only D2 can authenticate a resume. Keep the original tuple even after the root arrives.
        this.update({ retry: 'move' });
        const result = await store.moveTask(listUrl, uid, chosen);
        // Queued offline: it moves once the app is back online (shown as moving until then).
        if ((result.placement !== 'done' && result.placement !== 'queued') || result.remaining.length || result.failed) {
          const refused = result.placement === 'none' && !retry && !result.moved.length;
          this.update({
            owner: result.placement === 'pending' && result.moved.includes(uid) ? chosen : f.owner,
            retry: refused ? undefined : 'move',
            message: store.getSnapshot().notice ?? result.failed?.message ?? 'The move is incomplete. Tap Done to retry.',
          });
          store.clearNotice();
          return;
        }
        // A queued task stays in its list until the move runs.
        this.update({ owner: result.placement === 'queued' ? f.owner : chosen, retry: undefined });
      }
      this.finish();
    } catch {
      this.update({ message: 'Your changes could not be saved. Tap Done to retry.' });
    } finally {
      if (!this.closed && this.current.busy) this.update({ busy: false });
    }
  }
}
