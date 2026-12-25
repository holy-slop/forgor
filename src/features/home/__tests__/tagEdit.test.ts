import { makeWorkspace } from '../../../data/store/__tests__/fixtures';
import { selectBoards } from '../../../data/store/selectors';
import type { Workspace } from '../../../data/workspace';
import { accountSourceOf } from '../../sources';
import { editTagEverywhere, tagConfirmText, tagScope } from '../tagEdit';

/** Two lists (one read-only) and three boards: one with a "work" label, one without, one shared without MANAGE. */
async function setup() {
  const { workspace, ids } = await makeWorkspace({
    lists: [
      { name: 'A', tasks: [
        { title: 'one', tags: ['Work'] },
        { title: 'two', tags: ['work', 'home'], completed: true },
        { title: 'three', tags: ['home'] },
      ] },
      { name: 'Shared list', tasks: [{ title: 'ro', tags: ['WORK'] }] },
    ],
    boards: [
      { title: 'Board', labels: [{ title: 'work', color: '#FF0000' }], columns: [{ title: 'To do', cards: [{ title: 'Card' }] }] },
      { title: 'Other', labels: [{ title: 'Bug', color: '#FF0000' }] },
      { title: 'Shared', labels: [{ title: 'Work', color: '#FF0000' }] },
    ],
  });
  workspace.store.transact((tx) => {
    tx.put('lists', ids['Shared list'], { ...tx.get('lists', ids['Shared list'])!.data, readOnly: true });
    tx.put('boards', ids.Shared, { ...tx.get('boards', ids.Shared)!.data, canManage: false });
    tx.put('cards', ids.Card, { ...tx.get('cards', ids.Card)!.data, labelIds: [ids.work] });
  });
  return { workspace, ids, account: accountSourceOf(workspace) };
}

const scope = (workspace: Workspace, tag: string) => {
  const account = accountSourceOf(workspace);
  const state = workspace.store.getState();
  return tagScope(tag, { tasks: account.tasks(), lists: account.lists() }, selectBoards(state),
    [...state.tables.labels.values()].map((row) => row.data));
};
const tagsOf = (workspace: Workspace, list: string, uid: string) => workspace.task(list, uid)?.tags;
const labelTitles = (workspace: Workspace, board: string) =>
  workspace.boardSession(board).getSnapshot().labels.map((l) => l.title);

test('the scope counts writable reminders (completed too), editable boards and skipped lists and boards', async () => {
  const { workspace } = await setup();
  expect(scope(workspace, ' WORK ')).toEqual({ tasks: 2, boards: 1, readOnly: 1, skippedBoards: 1 });
  expect(scope(workspace, 'home')).toEqual({ tasks: 2, boards: 0, readOnly: 0, skippedBoards: 0 });
  expect(scope(workspace, 'bug')).toEqual({ tasks: 0, boards: 1, readOnly: 0, skippedBoards: 0 });
});

test('the confirmation copy', () => {
  expect(tagConfirmText('rename', 'Work', { tasks: 3, boards: 2, readOnly: 0, skippedBoards: 0 }, 'Job'))
    .toBe('Rename ‘Work’ to ‘Job’ on 3 reminders and 2 boards?');
  expect(tagConfirmText('delete', 'Work', { tasks: 3, boards: 2, readOnly: 1, skippedBoards: 0 }))
    .toBe('Delete ‘Work’ from 3 reminders and 2 boards? 1 read-only lists or boards are skipped.');
  // Skipped lists and boards are counted together.
  expect(tagConfirmText('rename', 'Work', { tasks: 3, boards: 1, readOnly: 1, skippedBoards: 2 }, 'Job'))
    .toBe('Rename ‘Work’ to ‘Job’ on 3 reminders and 1 boards? 3 read-only lists or boards are skipped.');
  expect(tagConfirmText('delete', 'Work', { tasks: 0, boards: 0, readOnly: 0, skippedBoards: 1 }))
    .toBe('Delete ‘Work’ from 0 reminders and 0 boards? 1 read-only lists or boards are skipped.');
});

test('editTagEverywhere renames in lists, on the boards that can be managed and in the recent tags', async () => {
  const { workspace, ids, account } = await setup();
  await workspace.meta.noteTagsUsed(['work', 'home']);
  await workspace.meta.noteLabelsUsed(['work']);
  await editTagEverywhere(account, 'Work', 'Job');
  expect(tagsOf(workspace, ids.A, 'one')).toEqual(['Job']);
  expect(tagsOf(workspace, ids.A, 'two')).toEqual(['Job', 'home']);
  expect(tagsOf(workspace, ids['Shared list'], 'ro')).toEqual(['WORK']);
  expect(labelTitles(workspace, ids.Board)).toEqual(['Job']);
  expect(labelTitles(workspace, ids.Shared)).toEqual(['Work']);
  // The card keeps its (renamed) label.
  expect(workspace.boardSession(ids.Board).card(ids.Card)?.labelIds).toEqual([ids.work]);
  await workspace.persisted();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(await workspace.meta.getRecentTags()).toEqual(['home', 'Job']);
  expect(await workspace.meta.getRecentLabels()).toEqual(['Job']);
});

test('editTagEverywhere deletes from lists and boards, taking the label off its cards', async () => {
  const { workspace, ids, account } = await setup();
  await editTagEverywhere(account, 'work', null);
  expect(tagsOf(workspace, ids.A, 'one')).toEqual([]);
  expect(tagsOf(workspace, ids.A, 'two')).toEqual(['home']);
  expect(labelTitles(workspace, ids.Board)).toEqual([]);
  expect(workspace.boardSession(ids.Board).card(ids.Card)?.labelIds).toEqual([]);
  // A board that cannot be managed is left as it is.
  expect(labelTitles(workspace, ids.Shared)).toEqual(['Work']);
});

test('editTagEverywhere asks the account once, with the cleaned name', async () => {
  const editTag = jest.fn(async () => ({ changed: 3 }));
  await editTagEverywhere({ editTag }, 'Work', ' #Job ');
  expect(editTag).toHaveBeenCalledWith('Work', 'Job');
  expect(editTag).toHaveBeenCalledTimes(1);
});

test('editTagEverywhere cleans the new name like the tag field, in lists and on boards', async () => {
  const { workspace, ids, account } = await setup();
  await editTagEverywhere(account, 'work', ' #Day  Job, ');
  expect(tagsOf(workspace, ids.A, 'one')).toEqual(['Day-Job']);
  expect(tagsOf(workspace, ids.A, 'two')).toEqual(['Day-Job', 'home']);
  expect(labelTitles(workspace, ids.Board)).toEqual(['Day-Job']);
});

test('editTagEverywhere writes nothing when the new name cleans to the tag or to nothing', async () => {
  const editTag = jest.fn(async () => ({ changed: 0 }));
  for (const to of ['#work', 'work,', ' # ', '']) await editTagEverywhere({ editTag }, 'work', to);
  expect(editTag).not.toHaveBeenCalled();
});

test('editTagEverywhere: a case-only rename renames', async () => {
  const { workspace, ids, account } = await setup();
  await editTagEverywhere(account, 'work', 'WORK');
  expect(tagsOf(workspace, ids.A, 'one')).toEqual(['WORK']);
  expect(tagsOf(workspace, ids.A, 'two')).toEqual(['WORK', 'home']);
  expect(labelTitles(workspace, ids.Board)).toEqual(['WORK']);
});
