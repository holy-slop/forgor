import { act } from 'react';
import { createRoot } from 'test-renderer';

import { androidTree } from '../../../__tests__/helpers/androidTree';
import type { Task } from '../../../model';
import { deleteTitle, destructivePrompt } from '../../../ui/components/confirm';
import { editingActivity } from '../../../ui/editingActivity';
import { WorkspaceContext } from '../../../ui/WorkspaceContext';
import { listFixture } from '../../__tests__/helpers/workspaceSource';
import { setTime, dueParts } from '../details/dueLogic';
import { ListPanel } from '../ListPanel';
import type { ListPanelProps, Panel } from '../panelProps';
import { TaskListScreen } from '../TaskListScreen';

/** The sheets of a list screen in Compose, over the real store: from the ⋮ menu or the selection to the stored result. */

jest.mock('expo', () => jest.requireActual('../../../__tests__/helpers/androidTree').mockExpo());
jest.mock('../../../../modules/forgor-compose');

const TASKS: (Partial<Task> & { title: string })[] = [
  { uid: 'trip', title: 'Plan trip', sortOrder: 1 },
  { uid: 'hotel', title: 'Book hotel', sortOrder: 1, parentUid: 'trip' },
  { uid: 'rent', title: 'Pay rent', sortOrder: 2, due: setTime('2026-05-01', 9, 30) },
  { uid: 'old', title: 'Old', sortOrder: 3, completed: true, completedAt: '2020-01-01T00:00:00.000Z' },
];

let root: ReturnType<typeof createRoot>;
let screen: ReturnType<typeof androidTree>;
let fx: Awaited<ReturnType<typeof listFixture>>;
const saveList = jest.fn(async () => {});
const deleteList = jest.fn(async (): Promise<string | undefined> => undefined);
const onDeleted = jest.fn();

async function prepare() {
  fx = await listFixture(TASKS, { others: [{ name: 'Work' }] });
  root = createRoot();
  screen = androidTree(root);
}
async function show() {
  await prepare();
  await act(async () => root.render(
    <WorkspaceContext.Provider value={fx.workspace}>
      <TaskListScreen title="Test" source={fx.source} account={fx.account} meta={fx.meta} saveList={saveList} deleteList={deleteList} onDeleted={onDeleted} />
    </WorkspaceContext.Provider>,
  ));
}
/** One panel by itself. */
async function showPanel(panel: Panel, props: Partial<ListPanelProps> = {}) {
  await prepare();
  const onClose = jest.fn();
  const element = (more: Partial<ListPanelProps> = {}) => (
    <ListPanel panel={panel} source={fx.source} account={fx.account} meta={fx.meta} accent="#007AFF" ids={['rent']} moving={false}
      saveList={saveList} runMove={jest.fn()} apply={jest.fn(() => true)} onClose={onClose} {...props} {...more} />
  );
  await act(async () => root.render(element()));
  return { onClose, update: (more: Partial<ListPanelProps>) => act(async () => root.render(element(more))) };
}
afterEach(async () => {
  await act(async () => root.unmount());
  fx.workspace.dispose();
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

const tasks = () => fx.source.getSnapshot().ui.tasks;
const select = async (...ids: string[]) => {
  await screen.press('more-menu');
  await screen.press('select-reminders');
  for (const id of ids) await screen.press('select-' + id);
};
const texts = () => screen.texts().join('\n');
const isOpen = () => screen.has('panel-cancel');

describe('Delete', () => {
  test.each([[['rent']], [['trip', 'rent']]])('%j: the question, then the deletion with subtasks', async (ids) => {
    await show();
    await select(...ids);
    await screen.press('bulk-delete');
    expect(screen.texts()).toEqual(expect.arrayContaining([deleteTitle(ids.length), destructivePrompt('delete', ids.length)]));
    expect(screen.isEnabled('panel-done')).toBe(true);
    await screen.press('panel-done');
    expect(isOpen()).toBe(false);
    expect(Object.keys(tasks())).toEqual(ids.length === 1 ? ['trip', 'hotel', 'old'] : ['old']);
    // The selection is over.
    expect(screen.has('select-old')).toBe(false);
  });

  test('Back and Cancel keep everything, and the selection', async () => {
    await show();
    await select('rent');
    await screen.press('bulk-delete');
    await screen.back();
    expect(isOpen()).toBe(false);
    await screen.press('bulk-delete');
    await screen.press('panel-cancel');
    expect(isOpen()).toBe(false);
    expect(tasks().rent).toBeDefined();
    expect(screen.modifier('select-rent', 'spoken')).toMatchObject({ selected: true });
  });
});

describe('Clear Completed', () => {
  const open = async (age: number) => {
    await screen.press('more-menu');
    await screen.press('clear-completed');
    await screen.press('clear-' + age);
  };

  test('asks with the number it deletes', async () => {
    await show();
    await open(3);
    expect(screen.texts()).toEqual(expect.arrayContaining(['Clear Completed', destructivePrompt('clear', 1)]));
    await screen.press('panel-done');
    expect(tasks().old).toBeUndefined();
  });

  test('says when there is nothing to delete', async () => {
    await show();
    await act(async () => { fx.source.dispatch({ type: 'setTasks', tasks: { rent: tasks().rent } }); });
    await open(0);
    expect(texts()).toContain(destructivePrompt('clear', 0));
    expect(screen.isEnabled('panel-done')).toBe(false);
  });
});

describe('Move to List', () => {
  test('moves the selected with their subtasks', async () => {
    await show();
    await select('trip');
    await screen.press('bulk-move');
    expect(texts()).toContain('Move to List');
    expect(screen.isEnabled('panel-done')).toBe(false);
    await screen.press('list-picker');
    await screen.press('list-option-1');
    await screen.press('panel-done');
    expect(isOpen()).toBe(false);
    expect(Object.keys(tasks())).toEqual(['rent', 'old']);
    expect(Object.values(fx.workspace.listSession(fx.ids.Work).getSnapshot().ui.tasks).map(t => t.title).sort()).toEqual(['Book hotel', 'Plan trip']);
  });

  test('a stopped move says why and offers Retry', async () => {
    await showPanel({ kind: 'move' }, {
      batch: { from: 'a', to: 'gone', items: [{ uid: 'rent', title: 'Pay rent', members: ['rent'], status: 'Refused' }], message: 'Could not move. Try again.' },
    });
    for (const text of ['Destination: Unavailable', 'Could not move. Try again.', 'Pay rent', 'Refused', 'Retry']) expect(texts()).toContain(text);
    expect(screen.has('list-picker')).toBe(false);
  });

  test('cannot be closed while it moves', async () => {
    const { onClose, update } = await showPanel({ kind: 'move' }, { moving: true });
    expect(screen.isEnabled('panel-cancel')).toBe(false);
    for (const how of ['swipe', 'scrim'] as const) await screen.leaveSheet(how);
    await screen.back();
    expect(isOpen()).toBe(true);
    expect(screen.has('panel-discard')).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
    await update({ moving: false });
    await screen.back();
    expect(onClose).toHaveBeenCalledWith(false);
  });
});

describe('Date', () => {
  test('sets the day and keeps each time', async () => {
    await show();
    await select('trip', 'rent');
    await screen.press('bulk-date');
    expect(screen.isEnabled('panel-done')).toBe(false);
    await act(async () => screen.get('due-date-toggle').props.onCheckedChange({ nativeEvent: { value: true } }));
    expect(texts()).toContain('Leave Time off to keep individual reminder times.');
    expect(screen.has('clear-due')).toBe(false);
    await act(async () => screen.get('due-date-picker').props.onDateSelected({ nativeEvent: { date: Date.UTC(2027, 2, 14) } }));
    await screen.press('panel-done');
    expect(tasks().trip.due).toBe('2027-03-14');
    expect(dueParts(tasks().rent.due)).toEqual({ day: '2027-03-14', timed: true, hour: 9, minute: 30 });
  });

  test('removes dates only after Done', async () => {
    await show();
    await select('rent');
    await screen.press('bulk-date');
    expect(screen.modifier('clear-due', 'spoken')?.state).toBeUndefined();
    await screen.press('clear-due');
    expect(texts()).toContain('Will remove due dates and their repeats');
    // The list's button behind it, named "Finish selection".
    expect(screen.saidNowhere()).toEqual(['Done']);
    expect(screen.modifier('clear-due', 'spoken')).toMatchObject({ state: 'Will remove due dates and their repeats' });
    expect(tasks().rent.due).toBeDefined();
    await screen.press('panel-done');
    expect(tasks().rent.due).toBeUndefined();
  });

  test('is not swiped away with a chosen date', async () => {
    await show();
    await select('rent');
    await screen.press('bulk-date');
    await screen.press('clear-due');
    await screen.leaveSheet('swipe');
    expect(isOpen()).toBe(true);
    await screen.press('panel-discard');
    expect(isOpen()).toBe(false);
    expect(tasks().rent.due).toBeDefined();
  });
});

describe('a choice is not lost by leaving', () => {
  const chosen: Record<'move' | 'tag' | 'date', () => Promise<void>> = {
    move: async () => { await screen.press('list-picker'); await screen.press('list-option-1'); },
    tag: () => screen.type('tag-field', 'soon\n'),
    date: () => screen.press('clear-due'),
  };
  test.each(['move', 'tag', 'date'] as const)('%s', async (kind) => {
    const { onClose } = await showPanel({ kind });
    await chosen[kind]();
    for (const leave of [() => screen.leaveSheet('swipe'), () => screen.leaveSheet('scrim'), screen.back]) {
      await leave();
      expect(screen.has('panel-discard')).toBe(true);
      await screen.press('panel-keep');
    }
    expect(onClose).not.toHaveBeenCalled();
    await screen.press('panel-cancel');
    expect(onClose).toHaveBeenCalledWith(false);
  });
});

describe('says what went wrong and stays open', () => {
  test('a deletion that is refused', async () => {
    const { onClose } = await showPanel({ kind: 'delete' }, { apply: () => false });
    await screen.press('panel-done');
    expect(screen.all('AlertDialogView')).toHaveLength(1);
    expect(texts()).toContain('Changes could not be saved.');
    expect(onClose).not.toHaveBeenCalled();
  });

  test('tags that are refused', async () => {
    await showPanel({ kind: 'tag' }, { apply: () => false });
    await screen.type('tag-field', 'soon\n');
    await screen.press('panel-done');
    expect(isOpen()).toBe(true);
    expect(texts()).toContain('Changes could not be saved.');
  });

  test('a move while a title edit is unsaved', async () => {
    await showPanel({ kind: 'move' });
    const message = 'Resolve the unsaved title edit before moving.';
    expect(texts()).not.toContain(message);
    const snapshot = fx.source.getSnapshot();
    const refused = { ...snapshot, refusedEdit: { uid: 'rent' } } as typeof snapshot;
    jest.spyOn(fx.source, 'getSnapshot').mockReturnValue(refused);
    await screen.press('list-picker');
    await screen.press('list-option-1');
    expect(texts()).toContain(message);
    expect(screen.isEnabled('panel-done')).toBe(false);
  });
});

test('Add Tags adds them to each and remembers them', async () => {
  await show();
  const note = jest.spyOn(fx.meta, 'noteTagsUsed');
  await select('trip', 'rent');
  await screen.press('bulk-tag');
  await screen.type('tag-field', 'soon\n');
  await screen.press('panel-done');
  expect([tasks().trip.tags, tasks().rent.tags]).toEqual([['soon'], ['soon']]);
  expect(note).toHaveBeenCalledWith(['soon']);
});

test('Add Tags: Done takes tags that are not drawn or not heard of yet', async () => {
  await show();
  await select('trip');
  await screen.press('bulk-tag');
  const field = screen.keyboard('tag-field');
  await act(async () => field.type('soon\nlater\n'));
  field.isStalled = true;
  field.type('home\n');
  await screen.press('panel-done');
  expect(tasks().trip.tags).toEqual(['soon', 'later', 'home']);
});

test('Add Tags: Done is on for text that is left, and adds it', async () => {
  await show();
  await select('trip');
  await screen.press('bulk-tag');
  await screen.type('tag-field', '  ');
  expect(screen.isEnabled('panel-done')).toBe(false);
  await screen.type('tag-field', 'soon');
  expect(screen.isEnabled('panel-done')).toBe(true);
  await screen.press('panel-done');
  expect(tasks().trip.tags).toEqual(['soon']);
  expect(isOpen()).toBe(false);
});

test('Add Tags: closing by a swipe asks about text that is left', async () => {
  await show();
  await select('trip');
  await screen.press('bulk-tag');
  await screen.type('tag-field', 'soon');
  await screen.leaveSheet('swipe');
  expect(screen.has('panel-discard')).toBe(true);
  await screen.press('panel-discard');
  expect(isOpen()).toBe(false);
  expect(tasks().trip.tags).toEqual([]);
});

describe('List Settings', () => {
  const open = async () => {
    await screen.press('more-menu');
    await screen.press('list-settings');
  };

  test('saves the name', async () => {
    await show();
    await open();
    await screen.type('settings-name', 'Errands');
    await screen.press('settings-save');
    expect(saveList).toHaveBeenCalledWith(expect.objectContaining({ name: 'Errands' }));
    expect(screen.has('settings-name')).toBe(false);
  });

  test('stays open with the error when saving fails', async () => {
    saveList.mockRejectedValueOnce(new Error('no'));
    await show();
    await open();
    await screen.type('settings-name', 'Errands');
    await screen.press('settings-save');
    expect(texts()).toContain('Could not update list information. Try again.');
  });

  test('cannot be left while it saves', async () => {
    let finish = () => {};
    saveList.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    await show();
    await open();
    await screen.type('settings-name', 'Errands');
    await screen.press('settings-save');
    await screen.leaveSheet('swipe');
    await screen.back();
    expect(screen.has('settings-name')).toBe(true);
    expect(screen.has('settings-cancel-discard')).toBe(false);
    await act(async () => finish());
    expect(screen.has('settings-name')).toBe(false);
  });

  test('deletes the list, closes, then leaves the screen', async () => {
    await show();
    await open();
    await screen.press('settings-delete');
    expect(deleteList).not.toHaveBeenCalled();
    await screen.press('confirm-delete');
    expect(deleteList).toHaveBeenCalledTimes(1);
    expect(onDeleted).toHaveBeenCalledTimes(1);
  });

  test('while the server is asked what else the list holds, it says so and stays', async () => {
    let answer: (failure?: string) => void = () => undefined;
    deleteList.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    await show();
    await open();
    await screen.press('settings-delete');
    await screen.press('confirm-delete');
    expect(screen.texts('settings-delete')).toEqual(['Checking…']);
    expect(screen.isEnabled('settings-cancel')).toBe(false);
    await act(async () => answer('It holds events.'));
    expect(screen.texts('settings-delete')).toEqual(['Delete List']);
    expect(screen.isEnabled('settings-cancel')).toBe(true);
  });

  test('a failed deletion says why and stays', async () => {
    deleteList.mockResolvedValueOnce('Could not reach the server.');
    await show();
    await open();
    await screen.press('settings-delete');
    await screen.press('confirm-delete');
    expect(texts()).toContain('Could not reach the server.');
    expect(onDeleted).not.toHaveBeenCalled();
  });
});

test('every panel counts as an editor while it is open', async () => {
  const before = editingActivity.getSnapshot();
  for (const kind of ['delete', 'move', 'tag', 'date'] as const) {
    const { onClose } = await showPanel({ kind });
    expect(editingActivity.getSnapshot()).toBe(before + 1);
    await screen.press('panel-cancel');
    expect(editingActivity.getSnapshot()).toBe(before);
    expect(onClose).toHaveBeenCalledTimes(1);
    if (kind !== 'date') { await act(async () => root.unmount()); fx.workspace.dispose(); }
  }
});
