import { act } from 'react';
import { createRoot } from 'test-renderer';

import { makeWorkspace } from '../../../data/store/__tests__/fixtures';
import { workspaceHome } from '../../__tests__/helpers/workspaceSource';
import { withWorkspace } from '../../__tests__/helpers/withWorkspace';
import { useHome } from '../useHome';

/**
 * A board shared without MANAGE carries the tag: its labels cannot be changed, so a tag edit skips
 * it, and Home shows no failure.
 */

it('a tag edit skips a board the user cannot manage and reports no failure', async () => {
  const { workspace, ids } = await makeWorkspace({
    lists: [{ name: 'A', tasks: [{ title: 'one', tags: ['work'] }] }],
    boards: [
      { title: 'Own', labels: [{ title: 'work', color: '#FF0000' }] },
      { title: 'Shared', labels: [{ title: 'Work', color: '#FF0000' }] },
    ],
  });
  workspace.store.transact((tx) => {
    tx.put('boards', ids.Shared, { ...tx.get('boards', ids.Shared)!.data, canManage: false });
  });
  const services = workspaceHome(workspace);
  const box = { view: undefined as unknown as ReturnType<typeof useHome> };
  function Home() {
    box.view = useHome(services, true);
    return null;
  }
  const root = createRoot();
  const labels = (board: string) => workspace.boardSession(board).getSnapshot().labels.map(l => l.title);
  try {
    await act(async () => { root.render(withWorkspace(workspace, <Home />)); });
    let message: string | undefined;
    await act(async () => { message = await box.view.editTag('work', 'Office'); });
    expect(message).toBe('');
    expect(workspace.task(ids.A, 'one')?.tags).toEqual(['Office']);
    expect(labels(ids.Own)).toEqual(['Office']);
    expect(labels(ids.Shared)).toEqual(['Work']);
  } finally {
    await act(async () => { root.unmount(); });
  }
});
