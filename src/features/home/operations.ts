import type { TaskList } from '../../model';
import type { LocalMeta } from '../../data/local';
import { sameColor } from '../../model/color';
import type { AccountSource } from '../sources';
import type { Draft } from './useHome';

/** The list's own icon, else the one kept on the device, else the default. */
export function resolveIcons(meta: LocalMeta, lists: readonly TaskList[]) {
  return Promise.all(lists.map(async list => ({
    ...list, icon: list.icon || await meta.getIcon(list.id) || 'list.bullet',
  })));
}

/**
 * Creates a list (no `listId`) at `draft.location`, or saves an existing list's settings. With `draft.initial` (what the
 * sheet opened with) only the fields that differ are changed, so an untouched Done writes nothing
 * (byte-for-byte rule); without it every field is written. Returns the list's id.
 */
export function saveList(account: Pick<AccountSource, 'createList' | 'updateList'>,
  { name, color, icon, initial, location }: Omit<Draft, 'listIds'>, listId?: string): string {
  if (!listId) return account.createList({ name, color, icon, location });
  const patch = {
    ...(initial?.name !== name ? { name } : {}),
    ...(!initial || !sameColor(initial.color, color) ? { color } : {}),
    ...(icon !== initial?.icon ? { icon } : {}),
  };
  if (Object.keys(patch).length) account.updateList(listId, patch);
  return listId;
}
