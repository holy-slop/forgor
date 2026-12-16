import type { AccountStore } from '../../../data/accountStore';
import type { LocalMeta, Section } from '../../../data/local';
import { applyDraft, draftFromTask, type TaskDraft } from './draft';

export interface DetailsEnv {
  store: AccountStore;
  meta?: LocalMeta;
}

export interface DetailsTarget {
  listUrl: string;
  uid: string;
}

interface Frame extends DetailsTarget {
  owner: string;
  chosen: string;
  draft?: TaskDraft;
  sections: Section[];
  section?: string;
  savedSection?: string;
  status: 'loading' | 'ready' | 'error';
  busy: boolean;
  retry?: 'move' | 'metadata';
  message?: string;
  /** Identity of `message`: pass it to `clearMessage` so only the shown message is acknowledged. */
  messageId?: number;
  nested: boolean;
}

/** One presentation. Synchronous guards also cover events queued before SwiftUI disables controls. */
export class DetailsSession {
  private current: Frame;
  private parents: Frame[] = [];
  private closed = false;
  private read = 0;
  private messages = 0;
  private listeners = new Set<() => void>();

  constructor(private env: DetailsEnv, target: DetailsTarget, private close: () => void) {
    this.current = this.frame(target);
  }

  private frame({ listUrl, uid }: DetailsTarget): Frame {
    const task = this.env.store.task(listUrl, uid);
    return {
      uid, listUrl, owner: listUrl, chosen: listUrl, draft: task && draftFromTask(task),
      status: this.env.meta ? 'loading' : 'ready', sections: [], busy: false, nested: !!this.parents.length,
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

  async load(chosen: string) {
    // Reading the initial options is safe during an external reservation.
    const initial = chosen === this.current.chosen && this.current.status === 'loading';
    if (this.closed || (!initial && !this.editable)) return;
    const token = ++this.read;
    const { meta } = this.env;
    const { uid, owner } = this.current;
    this.update({ chosen, sections: [], section: undefined, savedSection: undefined, status: meta ? 'loading' : 'ready' });
    if (!meta) return;
    try {
      const [sections, membership] = await Promise.all([meta.getSections(chosen), meta.getMembership(chosen)]);
      if (token !== this.read) return;
      const savedSection = chosen === owner ? membership[uid] : undefined;
      const section = sections.some(item => item.id === savedSection) ? savedSection : undefined;
      this.update({ sections, section, savedSection: section, status: 'ready' });
    } catch {
      if (token === this.read) this.update({ status: 'error' });
    }
  }

  select(list: string, section?: string) {
    const f = this.current;
    if (!this.editable || f.chosen !== list || f.status !== 'ready') return;
    if (!section || f.sections.some(item => item.id === section)) this.update({ section });
  }

  open(uid: string) {
    if (!this.editable || this.current.status === 'loading') return;
    const listUrl = this.current.owner;
    if (this.env.store.task(listUrl, uid)?.parentUid !== this.current.uid) return;
    this.parents.push(this.current);
    this.current = this.frame({ listUrl, uid });
    void this.load(listUrl);
  }

  cancel = () => {
    if (!this.locked) this.finish();
  };

  private finish() {
    this.read++;
    const parent = this.parents.pop();
    if (parent) {
      this.current = parent;
      this.update({});
    } else {
      this.closed = true;
      this.close();
    }
  }

  private async saveSection({ listUrl, chosen, uid, section, savedSection }: Frame) {
    const { meta } = this.env;
    if (!meta || (chosen === listUrl && section === savedSection)) return;
    const membership = { ...await meta.getMembership(chosen) };
    if (section) membership[uid] = section;
    else delete membership[uid];
    await meta.setMembership(chosen, membership);
    if (chosen !== listUrl) {
      const old = { ...await meta.getMembership(listUrl) };
      delete old[uid];
      await meta.setMembership(listUrl, old);
    }
  }

  async done() {
    const f = this.current;
    const { store } = this.env;
    const { uid, listUrl, chosen, draft, retry } = f;
    if (this.locked || this.controller.getSnapshot().readOnly || !draft || f.status !== 'ready') return;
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
        // Native fields keep their displayed text if the move or section write fails.
        // Compare future edits against that text and consume already-created children.
        const { title, notes, url } = draft;
        this.update({ draft: draftFromTask({ ...next[uid], title, notes, url }) });
      }
      if (chosen !== listUrl && retry !== 'metadata') {
        // Only D2 can authenticate a resume. Keep the original tuple even after the root arrives.
        this.update({ retry: 'move' });
        const result = await store.moveTask(listUrl, uid, chosen);
        if (result.placement !== 'done' || result.remaining.length || result.failed) {
          const refused = result.placement === 'none' && !retry && !result.moved.length;
          this.update({
            owner: result.placement === 'pending' && result.moved.includes(uid) ? chosen : f.owner,
            retry: refused ? undefined : 'move',
            message: store.getSnapshot().notice ?? result.failed?.message ?? 'The move is incomplete. Tap Done to retry.',
          });
          store.clearNotice();
          return;
        }
        this.update({ owner: chosen, retry: 'metadata' });
      }
      await this.saveSection(f);
      this.finish();
    } catch {
      this.update({ message: this.current.retry === 'metadata'
        ? 'Task moved. Could not save its section. Tap Done to retry.'
        : 'Your changes could not be saved. Tap Done to retry.' });
    } finally {
      if (!this.closed && this.current.busy) this.update({ busy: false });
    }
  }
}
