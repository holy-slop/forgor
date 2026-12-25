import { createDemoStore, DEMO_LISTS } from '../../../data/demo';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { makeWorkspace, type WorkspaceSeed } from '../../../data/store/__tests__/fixtures';
import type { Workspace } from '../../../data/workspace';
import { parseTodo, type Task } from '../../../model';
import type { HomeServices } from '../../home/useHome';
import { accountSourceOf, boardsSourceOf } from '../../sources';

/** The account source over a workspace (the app's own, `accountSourceOf`). */
export const workspaceAccount = accountSourceOf;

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
 * empty lists after them, `boards` seeds boards beside them.
 */
export async function demoWorkspace(now: Date, { only, readOnly = [], extra = [], boards = [] }: {
  only?: string[]; readOnly?: string[]; extra?: string[]; boards?: WorkspaceSeed['boards'];
} = {}) {
  const todos = createDemoStore(now);
  const demo = only ? DEMO_LISTS.filter((l) => only.includes(l.displayName)) : DEMO_LISTS;
  const lists = await Promise.all(demo.map(async (l) => ({
    name: l.displayName,
    tasks: (await todos.listTodos(l.url)).map((o) => parseTodo(o.ics)!.task),
  })));
  const { workspace, ids } = await makeWorkspace({ lists: [...lists, ...extra.map((name) => ({ name }))], boards });
  workspace.store.transact((tx) => {
    for (const name of readOnly) tx.put('lists', ids[name], { ...tx.get('lists', ids[name])!.data, readOnly: true });
  });
  return { workspace, ids, account: workspaceAccount(workspace) };
}

/** Home's services over a workspace, as Root builds them (no sync). */
export function workspaceHome(workspace: Workspace, more: Partial<HomeServices> = {}): HomeServices {
  return { account: workspaceAccount(workspace), meta: workspace.meta, boards: boardsSourceOf(workspace), ...more };
}
