/** Supply a separate store or namespace for each account. */
export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export class MemoryKeyValueStore implements KeyValueStore {
  private readonly entries = new Map<string, string>();

  async get(key: string) { return this.entries.get(key) ?? null; }
  async set(key: string, value: string) { this.entries.set(key, value); }
  async remove(key: string) { this.entries.delete(key); }
}

export interface ListGroup {
  id: string;
  name: string;
  listUrls: string[];
}

export interface Section {
  id: string;
  name: string;
  order: number;
}

/** Missing criteria impose no restriction. Ranges include both local calendar dates. */
export interface SmartListDefinition {
  id: string;
  name: string;
  icon: string;
  color: string;
  filter: {
    tags?: { mode: 'any' | 'all'; values: string[] };
    date?: { kind: 'today' | 'overdue' | 'scheduled' | 'hasTime' }
      | { kind: 'range'; start: string; end: string };
    listUrls?: string[];
    includeCompleted: boolean;
  };
}

export interface ListPrefs {
  sort: 'manual' | 'due' | 'created' | 'title';
  showCompleted: boolean;
}

export interface BoardPrefs {
  view: 'list' | 'columns';
  currentStackId?: number;
}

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

  getSections(url: string) { return this.read<Section[]>(`sections:${url}`, []); }
  setSections(url: string, sections: Section[]) { return this.write(`sections:${url}`, sections); }

  /** Task UID to section id. UIDs are unique only within a list. */
  getMembership(url: string) { return this.read<Record<string, string>>(`membership:${url}`, {}); }
  setMembership(url: string, membership: Record<string, string>) {
    return this.write(`membership:${url}`, membership);
  }

  getListPrefs(url: string) { return this.read<ListPrefs | null>(`list:${url}`, null); }
  setListPrefs(url: string, prefs: ListPrefs) { return this.write(`list:${url}`, prefs); }

  getBoardPrefs(id: number) { return this.read<BoardPrefs | null>(`board:${id}`, null); }
  setBoardPrefs(id: number, prefs: BoardPrefs) { return this.write(`board:${id}`, prefs); }

  getIcon(url: string) { return this.read<string | null>(`icon:${url}`, null); }
  setIcon(url: string, icon: string | null) {
    return icon === null ? this.store.remove(`icon:${url}`) : this.write(`icon:${url}`, icon);
  }

  /** Remove list-scoped keys, leaving shared groups and smart filters intact. */
  async forgetList(url: string) {
    await Promise.all(['sections', 'membership', 'list', 'icon'].map(
      prefix => this.store.remove(`${prefix}:${url}`),
    ));
  }

  forgetBoard(id: number) { return this.store.remove(`board:${id}`); }
}
