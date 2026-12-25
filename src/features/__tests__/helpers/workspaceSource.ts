import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { makeWorkspace, type WorkspaceSeed } from '../../../data/store/__tests__/fixtures';
import { selectListInfos, selectListTasks } from '../../../data/store/selectors';
import type { Workspace } from '../../../data/workspace';
import type { Task } from '../../../model';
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
