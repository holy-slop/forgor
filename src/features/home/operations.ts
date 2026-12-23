import { AuthError } from '../../data/errors';
import type { TaskListInfo } from '../../data/caldav';
import type { LocalMeta } from '../../data/local';
import { sameColor } from '../../model/color';
import { placeGroups } from './home';
import type { Draft, HomeServices } from './useHome';

type Services = Pick<HomeServices, 'meta' | 'lists' | 'registerList'>;

export function resolveIcons(meta: LocalMeta, lists: readonly TaskListInfo[]) {
  return Promise.all(lists.map(async list => ({
    ...list, icon: list.icon || await meta.getIcon(list.url) || 'list.bullet',
  })));
}

export interface ListProgress {
  localIcon?: string;
  remoteIcon?: string;
  confirmed?: { url: string; displayName: string; color: string };
}

/**
 * Creates a list, or saves an existing list's settings. With `draft.initial` (what the sheet
 * opened with) only the fields that differ are written, so an untouched Done writes nothing
 * (byte-for-byte rule); without it every field is written. A retry with the same `progress`
 * skips the steps that already succeeded.
 */
export async function saveList({ meta, lists, registerList }: Services,
  { name, color, icon, initial }: Omit<Draft, 'listUrls'>, url?: string, progress: ListProgress = {}) {
  const input = { displayName: name, color };
  const confirmed = progress.confirmed;
  url ??= confirmed?.url;
  if (!url) {
    url = (await lists.createList(input)).url;
    progress.confirmed = { url, ...input };
    registerList?.(url);
  } else {
    // A retry of a later step must not overwrite newer server metadata.
    const base = confirmed?.url === url ? confirmed
      : initial ? { displayName: initial.name, color: initial.color } : undefined;
    const patch = {
      ...(base?.displayName !== name ? { displayName: name } : {}),
      ...(!base || !sameColor(base.color, color) ? { color } : {}),
    };
    if (Object.keys(patch).length) await lists.updateList(url, patch);
    progress.confirmed = { url, ...input };
  }
  if (icon !== (progress.localIcon ?? initial?.icon)) {
    await meta.setIcon(url, icon);
    progress.localIcon = icon;
  }
  if (icon !== (progress.remoteIcon ?? initial?.icon)) {
    // Some servers reject custom DAV properties. Keep this patch independent.
    await lists.updateList(url, { icon }).catch(error => { if (error instanceof AuthError) throw error; });
    progress.remoteIcon = icon;
  }
  return url;
}

export class ListRemoval {
  private pending?: { url: string; groups: ReturnType<typeof placeGroups> };

  async remove({ lists, meta }: Services, url: string, rows: Parameters<typeof placeGroups>[0]) {
    if (!this.pending) {
      const groups = rows.flatMap(r => r.kind === 'group'
        ? [{ ...r.group, listUrls: r.group.listUrls.filter(u => u !== url) }] : []);
      if (rows.some(r => r.kind === 'list' && r.list.url === url)) {
        try {
          await lists.deleteList(url);
        } catch (error) {
          // A lost response is ambiguous until discovery confirms absence.
          const current = await lists.listTaskLists();
          if (current.some(l => l.url === url)) throw error;
        }
      }
      this.pending = { url, groups: placeGroups(rows, groups, url) };
    }
    await this.cleanup(meta);
  }

  async cleanup(meta: LocalMeta) {
    if (!this.pending) return;
    await meta.forgetList(this.pending.url);
    await meta.setGroups(this.pending.groups);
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
