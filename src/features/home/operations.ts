import { AuthError } from '../../data/errors';
import type { TaskListInfo } from '../../data/caldav';
import type { LocalMeta } from '../../data/local';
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
  confirmed?: { url: string; displayName: string; color: string };
}

export async function saveList({ meta, lists, registerList }: Services,
  { name, color, icon }: Omit<Draft, 'listUrls'>, url?: string, progress: ListProgress = {}) {
  const input = { displayName: name, color };
  const confirmed = progress.confirmed;
  url ??= confirmed?.url;
  if (!url) {
    url = (await lists.createList(input)).url;
    progress.confirmed = { url, ...input };
    registerList?.(url);
  } else if (confirmed?.url !== url || confirmed.displayName !== name || confirmed.color !== color) {
    // A retry of the icon step must not overwrite newer server metadata.
    await lists.updateList(url, input);
    progress.confirmed = { url, ...input };
  }
  if (progress.localIcon !== icon) {
    await meta.setIcon(url, icon);
    progress.localIcon = icon;
  }
  // Some servers reject custom DAV properties. Keep this patch independent.
  await lists.updateList(url, { icon }).catch(error => { if (error instanceof AuthError) throw error; });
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
  private running?: Promise<boolean>;
  private full?: Promise<boolean>;

  run(work: () => Promise<boolean>, full: boolean): Promise<boolean> {
    if (this.full) return full ? this.full : Promise.resolve(false);
    if (this.running && !full) return Promise.resolve(false);
    if (full) {
      const run = this.running ? this.running.then(work, work) : work();
      this.full = run.finally(() => { this.full = undefined; });
      return this.full;
    }
    this.running = work().finally(() => { this.running = undefined; });
    return this.running;
  }
}
