import type { Task } from '../model';
import { keptFromRecords, keptKey, keptPrefix, keptSeqKey } from './taskRecords';
import type { KeptTitle } from './taskListTypes';

/** A screen's typed but uncommitted titles (uid -> text), e.g. an inline editor's buffer. */
export type TitleSource = () => Readonly<Record<string, string>>;

export interface KeptTitlesHost {
  /** The kept titles changed: their records are written with the next batch. */
  moved(): void;
  now(): Date;
  log(message: string): void;
}

/**
 * The titles one list kept for Copy and Discard (FX6 C1, round 4 ruling): text typed but not
 * committed when the list left the account. Each is its own record (`kept/<list>/<id>`, plus the
 * id counter), never task state, and is never sent. Also the screens' editor buffers it is staged
 * from, and the kept-title records that couldn't be read (counted, never sent).
 */
export class KeptTitles {
  /** Replaced (never mutated) on change, so it can be the snapshot's `kept` as it is. */
  titles: readonly KeptTitle[] = [];
  private seq = 0;
  private readonly inputs = new Map<TitleSource, () => void>();
  private stored = new Set<number>();
  private storedSeq = 0;
  /** The stored counter couldn't be read: it is never written (ids continue above `now`). */
  private seqUnreadable = false;
  /** Kept-title records that couldn't be read. */
  unreadable = 0;
  /** Their keys (deleted by `TaskListStorage.discardUnreadable`). */
  unreadableKeys: string[] = [];

  constructor(private readonly listUrl: string, private readonly host: KeptTitlesHost) {}

  /** Gives up one kept title (Discard), or every one when no id is given. False: nothing changed. */
  discard(id?: number): boolean {
    const next = id === undefined ? [] : this.titles.filter((k) => k.id !== id);
    if (next.length === this.titles.length) return false;
    this.titles = next;
    this.host.moved();
    return true;
  }

  /** Gives up every kept title (the list's pending work is discarded). */
  clear() {
    if (this.titles.length) this.host.moved();
    this.titles = [];
  }

  /** See `TaskListController.watchInput`. */
  watch(source: TitleSource, retire: () => void): () => void {
    this.inputs.set(source, retire);
    return () => {
      this.inputs.delete(source);
    };
  }

  /**
   * Keeps each watched source's typed title that differs from its task (`task`) and isn't kept yet,
   * stamped `at`; every source is then retired and dropped. Returns how many were added.
   */
  stage(task: (uid: string) => Task | undefined, at: string): number {
    const added: KeptTitle[] = [];
    for (const [source, retire] of [...this.inputs]) {
      for (const [uid, title] of Object.entries(source())) {
        const current = task(uid);
        if (!current || !title.trim() || title === current.title) continue;
        if ([...this.titles, ...added].some((k) => k.uid === uid && k.title === title)) continue;
        added.push({ id: ++this.seq, uid, listUrl: this.listUrl, title, at });
      }
      this.inputs.delete(source);
      retire();
    }
    if (added.length) {
      this.titles = [...this.titles, ...added];
      this.host.moved();
    }
    return added.length;
  }

  /**
   * Restores the kept-title records (`rows`; `corrupt`: ids whose records couldn't be read;
   * `storedSeq`: the stored counter, undefined when unreadable). Counts the unreadable ones at
   * once; the returned function adds the restored titles, and returns how many (the caller runs it
   * once the list's tasks are restored). Titles already in memory are kept.
   */
  restore(rows: { key: string; value: unknown }[], corrupt: string[], storedSeq: unknown): () => number {
    const kept = keptFromRecords(this.listUrl, rows);
    const seqValid = typeof storedSeq === 'number' && Number.isInteger(storedSeq) && storedSeq >= 0;
    this.seqUnreadable = !seqValid;
    // An unreadable counter is recoverable (ids continue above it, see below): it blocks nothing.
    this.unreadable = corrupt.length + kept.corrupt.length;
    this.unreadableKeys = [...corrupt, ...kept.corrupt].map((id) => keptPrefix(this.listUrl) + id);
    if (!seqValid) this.host.log('hydrate: kept-title counter unreadable');
    return () => {
      const ids = new Set(this.titles.map((k) => k.id));
      const restored = kept.titles.filter((k) => !ids.has(k.id));
      this.stored = new Set(kept.titles.map((k) => k.id));
      this.storedSeq = seqValid ? storedSeq : 0;
      const unreadableIds = [...corrupt, ...kept.corrupt].map(Number).filter(Number.isFinite);
      // An unreadable counter may be above every stored id: continue above any counter value.
      const floor = seqValid ? storedSeq : this.host.now().getTime();
      this.seq = Math.max(this.seq, floor, ...this.stored, ...unreadableIds);
      if (restored.length) this.titles = [...restored, ...this.titles];
      return restored.length;
    };
  }

  /** The unreadable kept-title records were deleted. */
  forgetUnreadable() {
    this.unreadable = 0;
    this.unreadableKeys = [];
  }

  /**
   * Adds the kept-title records that changed since the last stored batch to `puts` and `deletes`.
   * Returns the batch's `written` callback.
   */
  batch(puts: { key: string; value: unknown }[], deletes: string[]): () => void {
    const keptIds = new Set(this.titles.map((k) => k.id));
    const seq = this.seq;
    for (const k of this.titles) if (!this.stored.has(k.id)) puts.push({ key: keptKey(this.listUrl, k.id), value: k });
    for (const id of this.stored) if (!keptIds.has(id)) deletes.push(keptKey(this.listUrl, id));
    if (!this.seqUnreadable && seq > this.storedSeq) puts.push({ key: keptSeqKey(this.listUrl), value: seq });
    return () => {
      this.stored = keptIds;
      this.storedSeq = Math.max(this.storedSeq, seq);
    };
  }
}
