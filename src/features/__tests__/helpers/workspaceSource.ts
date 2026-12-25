import { BoardListController, type DeckApi } from '../../../data/deck';
import { createDemoStore, DEMO_LISTS } from '../../../data/demo';
import type { DueItem, DueItemsSource } from '../../../data/dueItems';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { makeWorkspace, type WorkspaceSeed } from '../../../data/store/__tests__/fixtures';
import { selectListInfos, selectListTasks } from '../../../data/store/selectors';
import type { Workspace } from '../../../data/workspace';
import { parseTodo, type Task } from '../../../model';
import type { DueFeed, HomeServices } from '../../home/useHome';
import type { AccountSource } from '../../sources';

/** The account source over a workspace, for screen tests (the app's own comes with the workspace in Root). */
export function workspaceAccount(workspace: Workspace): AccountSource {
  const state = () => workspace.store.getState();
  return {
    subscribe: (listener) => workspace.store.subscribe(listener),
    lists: () => selectListInfos(state()),
    tasks: () => selectListTasks(state()),
    listSource: (id) => workspace.listSession(id),
    task: (id, uid) => workspace.task(id, uid),
    moveTask: async (from, uid, to) => workspace.moveTask(from, uid, to),
    createList: (input) => workspace.createList(input),
    updateList: (id, { displayName, ...rest }) =>
      workspace.updateList(id, displayName === undefined ? rest : { ...rest, name: displayName }),
    reorderLists: (ids) => workspace.reorderLists(ids),
    deleteList: (id) => workspace.deleteList(id),
    editTag: async (from, to) => workspace.editTag(from, to),
    dispatch: (id, action) => workspace.listSession(id).dispatch(action),
  };
}

/** One list (named `Test` unless given) with these tasks, its session, the account source and device metadata. */
export async function listFixture(
  tasks: (Partial<Task> & { title: string })[],
  { name = 'Test', others = [] }: { name?: string; others?: NonNullable<WorkspaceSeed['lists']> } = {},
) {
  const { workspace, ids } = await makeWorkspace({ lists: [{ name, tasks }, ...others] });
  const listId = ids[name];
  const source = workspace.listSession(listId);
  const account = workspaceAccount(workspace);
  const meta = new LocalMeta(new MemoryKeyValueStore());
  return { workspace, ids, listId, source, account, meta };
}

/**
 * The demo's sample lists and reminders (`DEMO_LISTS`, `DEMO_TASKS` and the extras) on a workspace,
 * by list name; `only` keeps just these lists, `readOnly` names lists made read-only, `extra` adds
 * empty lists after them.
 */
export async function demoWorkspace(now: Date, { only, readOnly = [], extra = [] }: {
  only?: string[]; readOnly?: string[]; extra?: string[];
} = {}) {
  const todos = createDemoStore(now);
  const demo = only ? DEMO_LISTS.filter((l) => only.includes(l.displayName)) : DEMO_LISTS;
  const lists = await Promise.all(demo.map(async (l) => ({
    name: l.displayName,
    tasks: (await todos.listTodos(l.url)).map((o) => parseTodo(o.ics)!.task),
  })));
  const { workspace, ids } = await makeWorkspace({ lists: [...lists, ...extra.map((name) => ({ name }))] });
  workspace.store.transact((tx) => {
    for (const name of readOnly) tx.put('lists', ids[name], { ...tx.get('lists', ids[name])!.data, readOnly: true });
  });
  return { workspace, ids, account: workspaceAccount(workspace) };
}

/** The old due-card feed over a `DueItemsSource`, as Root builds it over the account store. */
export function dueFeed(source: DueItemsSource): DueFeed & { load(): Promise<void> } {
  let items: readonly DueItem[] = [];
  const listeners = new Set<() => void>();
  const load = async () => {
    items = await source.listDueItems();
    listeners.forEach((l) => l());
  };
  return {
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    items: () => items,
    refresh: load,
    load,
  };
}

/** Home's services over a workspace: no boards (an empty Deck), no sync. */
export function workspaceHome(workspace: Workspace, more: Partial<HomeServices> = {}): HomeServices {
  const deck = { listBoards: async () => [] } as unknown as DeckApi;
  return { account: workspaceAccount(workspace), meta: workspace.meta, deck, boards: new BoardListController({ api: deck }), ...more };
}
