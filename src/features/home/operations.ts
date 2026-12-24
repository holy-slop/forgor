import type { TaskListInfo } from '../../data/caldav';
import type { CollectionController } from '../../data/collections';
import type { LocalMeta } from '../../data/local';
import { sameColor } from '../../model/color';
import { placeGroups, type Group } from './home';
import type { Draft } from './useHome';

type Collections = Pick<CollectionController, 'create' | 'update' | 'remove' | 'flush' | 'failure' | 'current' | 'retry'>;
interface Services {
  meta: LocalMeta;
  collections: Collections;
}

export function resolveIcons(meta: LocalMeta, lists: readonly TaskListInfo[]) {
  return Promise.all(lists.map(async list => ({
    ...list, icon: list.icon || await meta.getIcon(list.url) || 'list.bullet',
  })));
}

export interface ListProgress {
  /** The list this save created or changed: a retry doesn't create it again. */
  url?: string;
  /** This save created the list: a retry sends a refused create again. */
  created?: boolean;
  localIcon?: string;
}

/**
 * Writes Home's groups with the membership as it stands when the write runs (inside the serialised
 * group update): a list moved to the URL its create got is named there, and a list forgotten
 * meanwhile (e.g. its delete went out in the background) is left out instead of being put back.
 */
export function writeGroups(meta: LocalMeta, collections: Pick<CollectionController, 'current' | 'forgotten'>, groups: Group[]) {
  return meta.updateGroups<Group>(() => groups.map(g => ({
    ...g, listUrls: [...new Set(g.listUrls.map(url => collections.current(url)))].filter(url => !collections.forgotten(url)),
  })));
}

/** Sends the lists' queued changes; a refusal of this list's change is thrown (offline just waits). */
async function sent(collections: Collections, ...urls: string[]) {
  await collections.flush();
  const failure = urls.map(url => collections.failure(url)).find(Boolean);
  if (failure) throw failure;
}

/**
 * Creates a list, or saves an existing list's settings, through the `CollectionController`
 * (offline too: the change is queued and sent when it can be). With `draft.initial` (what the sheet
 * opened with) only the fields that differ are changed, so an untouched Done writes nothing
 * (byte-for-byte rule); without it every field is written. The icon is also kept locally (some
 * servers refuse the dead property). A retry with the same `progress` doesn't create the list
 * twice: it sends a refused create or change again.
 */
export async function saveList({ meta, collections }: Services,
  { name, color, icon, initial }: Omit<Draft, 'listUrls'>, url?: string, progress: ListProgress = {}) {
  url ??= progress.url;
  if (!url) {
    url = collections.create({ displayName: name, color, icon });
    progress.created = true;
  } else if (progress.created) {
    collections.retry(url);
  } else {
    const patch = {
      ...(initial?.name !== name ? { displayName: name } : {}),
      ...(!initial || !sameColor(initial.color, color) ? { color } : {}),
      ...(icon !== initial?.icon ? { icon } : {}),
    };
    // Again on a retry: a change already sent is equal to the server's and is dropped.
    if (Object.keys(patch).length) collections.update(url, patch);
  }
  progress.url = url;
  if (icon !== (progress.localIcon ?? initial?.icon)) {
    await meta.setIcon(url, icon);
    progress.localIcon = icon;
  }
  await sent(collections, url);
  return collections.current(url);
}

/**
 * Deletes a list (queued offline; the `CollectionController` checks the cloud first), then places
 * Home's groups without it. Its icon, preferences and group membership go only when the list is
 * forgotten (the account store), so a delete held on #29 and kept, or refused, keeps them. A
 * refused delete is thrown and changes nothing; a retry after a local failure only places groups.
 */
export class ListRemoval {
  private pending?: { url: string; positions: Map<string, number | undefined> };

  async remove({ collections, meta }: Services, url: string, rows: Parameters<typeof placeGroups>[0]) {
    if (!this.pending) {
      if (rows.some(r => r.kind === 'list' && r.list.url === url)) {
        collections.remove(url);
        await sent(collections, url);
      }
      const groups = rows.flatMap(r => r.kind === 'group' ? [r.group] : []);
      this.pending = { url, positions: new Map(placeGroups(rows, groups, url).map(g => [g.id, g.position])) };
    }
    await this.cleanup(meta);
  }

  /** Writes the groups' new positions, keeping their stored membership (the account store edits it). */
  async cleanup(meta: LocalMeta) {
    if (!this.pending) return;
    const { positions } = this.pending;
    await meta.updateGroups<Group>(groups => groups.map(g => positions.has(g.id) ? { ...g, position: positions.get(g.id) } : g));
    this.pending = undefined;
  }

  get pendingUrl() { return this.pending?.url; }
}

export class HomeQueue {
  private tail?: Promise<boolean>;
  private full?: Promise<boolean>;

  /** Jobs run one at a time in arrival order. A full job joins a pending full job. */
  run(work: () => Promise<boolean>, full: boolean): Promise<boolean> {
    if (full && this.full) return this.full;
    // An idle queue starts the work synchronously.
    const job = this.tail ? this.tail.then(work, work) : work();
    this.tail = job;
    const settle = () => { if (this.tail === job) this.tail = undefined; };
    job.then(settle, settle);
    if (!full) return job;
    const pending: Promise<boolean> = job.finally(() => {
      if (this.full === pending) this.full = undefined;
    });
    this.full = pending;
    return pending;
  }
}
