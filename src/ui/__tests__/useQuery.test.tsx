import { act } from 'react';
import { createRoot } from 'test-renderer';

import { makeWorkspace } from '../../data/store/__tests__/fixtures';
import { selectLists } from '../../data/store/selectors';
import { updateList } from '../../data/store/lists';
import { useQuery } from '../useQuery';
import { useWorkspace, WorkspaceContext } from '../WorkspaceContext';

test('useQuery re-renders only when the selected value changes', async () => {
  const { workspace, ids } = await makeWorkspace({ lists: [{ name: 'Home' }], boards: [{ title: 'Plan' }] });
  const seen: string[][] = [];
  function Names() {
    const lists = useQuery(selectLists);
    seen.push(lists.map((l) => l.name));
    return null;
  }
  const root = createRoot();
  await act(async () => root.render(<WorkspaceContext.Provider value={workspace}><Names /></WorkspaceContext.Provider>));
  expect(seen).toEqual([['Home']]);
  // A change elsewhere in the store leaves the lists as they are: no render.
  await act(async () => workspace.boardSession(ids.Plan).updateBoard({ title: 'Launch' }));
  expect(seen).toHaveLength(1);
  await act(async () => workspace.store.transact((tx) => updateList(tx, ids.Home, { name: 'House' })));
  expect(seen).toEqual([['Home'], ['House']]);
  await act(async () => root.unmount());
});

test('useWorkspace throws outside a provider', () => {
  function Bare() {
    useWorkspace();
    return null;
  }
  const error = jest.spyOn(console, 'error').mockImplementation(() => {});
  const root = createRoot();
  expect(() => act(() => root.render(<Bare />))).toThrow(/WorkspaceContext/);
  error.mockRestore();
});
