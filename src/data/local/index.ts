import { tagKey } from '../../model/tags';
import type { KeyValueStore } from './store';

export { MemoryKeyValueStore, type KeyValueStore } from './store';

export interface ListGroup {
  id: string;
  name: string;
  listUrls: string[];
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
  currentStackId?: number;
}

const RECENT_TAGS = 'recentTags';
/** Deck labels get their own list: they are board objects, and titles that differ in case are different labels. */
const RECENT_LABELS = 'recentLabels';
const MAX_RECENT_TAGS = 10;

/** Each entry is an independent JSON snapshot. Storage failures propagate to the caller. */
export class LocalMeta {
  constructor(private readonly store: KeyValueStore) {}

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

  getGroups() { return this.read<ListGroup[]>('groups', []); }
  setGroups(groups: ListGroup[]) { return this.write('groups', groups); }

  getSmartLists() { return this.read<SmartListDefinition[]>('smartLists', []); }
  setSmartLists(lists: SmartListDefinition[]) { return this.write('smartLists', lists); }

  getListPrefs(url: string) { return this.read<ListPrefs | null>(`list:${url}`, null); }
  setListPrefs(url: string, prefs: ListPrefs) { return this.write(`list:${url}`, prefs); }

  getBoardPrefs(id: number) { return this.read<BoardPrefs | null>(`board:${id}`, null); }
  setBoardPrefs(id: number, prefs: BoardPrefs) { return this.write(`board:${id}`, prefs); }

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
    const groups = await this.getGroups();
    if (groups.some(g => g.listUrls.includes(url))) {
      await this.setGroups(groups.map(g => ({ ...g, listUrls: g.listUrls.filter(u => u !== url) })));
    }
    await this.forgetList(url);
  }

  /** A list got another URL (created offline at a slug that was taken): its local data follows it. */
  async renameList(from: string, to: string) {
    const icon = await this.getIcon(from);
    if (icon !== null) await this.setIcon(to, icon);
    const prefs = await this.getListPrefs(from);
    if (prefs) await this.setListPrefs(to, prefs);
    const groups = await this.getGroups();
    if (groups.some(g => g.listUrls.includes(from))) {
      await this.setGroups(groups.map(g => ({ ...g, listUrls: g.listUrls.map(u => u === from ? to : u) })));
    }
    await this.forgetList(from);
  }

  forgetBoard(id: number) { return this.store.remove(`board:${id}`); }
}
