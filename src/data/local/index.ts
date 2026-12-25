import { tagKey } from '../../model/tags';
import type { KeyValueStore } from './store';

export { MemoryKeyValueStore, type KeyValueStore } from './store';

export interface ListGroup {
  id: string;
  name: string;
  listIds: string[];
}

/** Missing criteria impose no restriction. Ranges include both local calendar dates. */
export interface SmartListDefinition {
  id: string;
  name: string;
  icon: string;
  color: string;
  filter: import('../../model/queries').SmartListFilter;
}

export interface ListPrefs {
  sort: 'manual' | 'due' | 'created' | 'title';
  showCompleted: boolean;
}

export interface BoardPrefs {
  view: 'list' | 'columns';
  currentColumnId?: string;
}

const RECENT_TAGS = 'recentTags';
/** Deck labels get their own list: they are board objects, and titles that differ in case are different labels. */
const RECENT_LABELS = 'recentLabels';
const MAX_RECENT_TAGS = 10;

/** Per store and key: the tail of its serialised reads and writes (shared by every `LocalMeta`). */
const queues = new WeakMap<KeyValueStore, Map<string, Promise<unknown>>>();

/** Each entry is an independent JSON snapshot. Storage failures propagate to the caller. */
export class LocalMeta {
  constructor(private readonly store: KeyValueStore) {}

  /** Runs after every earlier serialised task on this store's key (of any `LocalMeta` instance). */
  private serial<T>(key: string, task: () => Promise<T>): Promise<T> {
    let tails = queues.get(this.store);
    if (!tails) queues.set(this.store, (tails = new Map()));
    const run = (tails.get(key) ?? Promise.resolve()).then(task);
    tails.set(key, run.catch(() => undefined));
    return run;
  }

  private async read<T>(key: string, fallback: T): Promise<T> {
    const raw = await this.store.get(key);
    if (raw === null) return fallback;
    try {
      const entry = JSON.parse(raw);
      return entry?.version === 1 ? entry.value ?? fallback : fallback;
    } catch {
      return fallback;
    }
  }

  private write(key: string, value: unknown) {
    return this.store.set(key, JSON.stringify({ version: 1, value }));
  }

  /**
   * The stored groups; one without a list ids array (saved by an earlier build of this branch under
   * another field name) reads as having no lists.
   */
  private async readGroups<G extends ListGroup>(): Promise<G[]> {
    const stored = await this.read<G[]>('groups', []);
    return stored.map(g => (Array.isArray(g.listIds) ? g : { ...g, listIds: [] }));
  }

  /** Groups are written by Home and by the workspace (a deleted list): reads and writes run in order. */
  getGroups() { return this.serial('groups', () => this.readGroups()); }
  setGroups(groups: ListGroup[]) { return this.serial('groups', () => this.write('groups', groups)); }

  /** Read-modify-write of the groups, with no other group write in between. Returns the stored groups. */
  updateGroups<G extends ListGroup>(change: (groups: G[]) => G[]) {
    return this.serial('groups', async () => {
      const stored = await this.readGroups<G>();
      const groups = change(stored);
      if (JSON.stringify(groups) !== JSON.stringify(stored)) await this.write('groups', groups);
      return groups;
    });
  }

  getSmartLists() { return this.read<SmartListDefinition[]>('smartLists', []); }
  setSmartLists(lists: SmartListDefinition[]) { return this.write('smartLists', lists); }

  getListPrefs(url: string) { return this.read<ListPrefs | null>(`list:${url}`, null); }
  setListPrefs(url: string, prefs: ListPrefs) { return this.write(`list:${url}`, prefs); }

  getBoardPrefs(id: string) { return this.read<BoardPrefs | null>(`board:${id}`, null); }
  setBoardPrefs(id: string, prefs: BoardPrefs) { return this.write(`board:${id}`, prefs); }

  /** Tags recently applied in the app, most recent first. */
  getRecentTags() { return this.read<string[]>(RECENT_TAGS, []); }

  /**
   * Moves each tag to the front (the last one ends up first), unique by `tagKey`,
   * keeping the newest spelling. Returns the stored list.
   */
  async noteTagsUsed(tags: readonly string[]) {
    let recent = await this.getRecentTags();
    for (const tag of tags) {
      const key = tagKey(tag);
      if (key) recent = [tag, ...recent.filter(t => tagKey(t) !== key)];
    }
    recent = recent.slice(0, MAX_RECENT_TAGS);
    await this.write(RECENT_TAGS, recent);
    return recent;
  }

  getRecentLabels() { return this.read<string[]>(RECENT_LABELS, []); }

  /**
   * Like `noteTagsUsed`, for Deck label titles: unique by exact title (Deck allows labels that
   * differ only in case). Returns the stored list.
   */
  async noteLabelsUsed(titles: readonly string[]) {
    let recent = await this.getRecentLabels();
    for (const title of titles) {
      if (title.trim()) recent = [title, ...recent.filter(t => t !== title)];
    }
    recent = recent.slice(0, MAX_RECENT_TAGS);
    await this.write(RECENT_LABELS, recent);
    return recent;
  }

  /**
   * After a tag was renamed (`to`) or deleted (`to === null`) everywhere: the recent tags and the
   * recent labels name it under its new name, in its place, or no longer. Matched by trimmed
   * lower-case key; a name that ends up twice is kept once, where it is most recent.
   */
  async renameRecentTag(from: string, to: string | null) {
    const key = tagKey(from);
    if (!key) return;
    const rename = (recent: string[], same: (a: string, b: string) => boolean) => {
      const out: string[] = [];
      for (const t of recent) {
        const next = tagKey(t) === key ? to : t;
        if (next !== null && !out.some(o => same(o, next))) out.push(next);
      }
      return out;
    };
    await this.write(RECENT_TAGS, rename(await this.getRecentTags(), (a, b) => tagKey(a) === tagKey(b)));
    await this.write(RECENT_LABELS, rename(await this.getRecentLabels(), (a, b) => a === b));
  }

  getIcon(url: string) { return this.read<string | null>(`icon:${url}`, null); }
  setIcon(url: string, icon: string | null) {
    return icon === null ? this.store.remove(`icon:${url}`) : this.write(`icon:${url}`, icon);
  }

  /**
   * Remove list-scoped keys, leaving shared groups and smart filters intact. `sections:` and
   * `membership:` hold sections from earlier versions: no longer read, but still removed here.
   */
  async forgetList(url: string) {
    await Promise.all(['sections', 'membership', 'list', 'icon'].map(
      prefix => this.store.remove(`${prefix}:${url}`),
    ));
  }

  /**
   * The list is gone for good (deleted, or discarded after the cloud deleted it): its local data
   * goes and it leaves its group. Other group fields (e.g. Home's positions) stay as they are.
   */
  async removeList(url: string) {
    await this.updateGroups(groups => groups.map(g => g.listIds.includes(url)
      ? { ...g, listIds: g.listIds.filter(u => u !== url) } : g));
    await this.forgetList(url);
  }

  /** A list got another URL (created offline at a slug that was taken): its local data follows it. */
  async renameList(from: string, to: string) {
    const icon = await this.getIcon(from);
    if (icon !== null) await this.setIcon(to, icon);
    const prefs = await this.getListPrefs(from);
    if (prefs) await this.setListPrefs(to, prefs);
    await this.updateGroups(groups => groups.map(g => g.listIds.includes(from)
      ? { ...g, listIds: g.listIds.map(u => u === from ? to : u) } : g));
    await this.forgetList(from);
  }

  forgetBoard(id: string) { return this.store.remove(`board:${id}`); }

  /** A board created here got its server id: its preferences follow it (unless it has its own). */
  async moveBoardPrefs(from: string, to: string) {
    const prefs = await this.getBoardPrefs(from);
    if (prefs && !(await this.getBoardPrefs(to))) await this.setBoardPrefs(to, prefs);
    await this.forgetBoard(from);
  }
}
