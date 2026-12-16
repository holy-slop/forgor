import { MemoryTodoStore } from '../../../../data/memoryStore';
import { createTodoIcs } from '../../../../model';
import { TaskListController } from '../../../../data/taskListController';
import { useKeyboardHandoff, type LatestList } from '../../useKeyboardHandoff';

// Exercise the hook's captured callbacks even after a native Menu restores focus.
jest.mock('react', () => ({
  useMemo: (make: () => unknown) => make(),
  useEffect: jest.fn(),
  useState: (init: unknown) => [typeof init === 'function' ? init() : init, jest.fn()],
  useRef: (current: unknown) => ({ current }),
}));

test('suspending blurs native fields and blocks stale Return, focus and deletion', async () => {
  const state = { editingUid:'a', tasks:{ a:{ title:'A' } } };
  const dispatch = jest.fn(() => true);
  const controller = { dispatch, getSnapshot: () => ({ ui:state }) } as unknown as TaskListController;
  const { editing, drafts } = useKeyboardHandoff(controller, { current:{ state, rows:[] } } as unknown as LatestList);
  drafts.set('a','Typed');
  const blur = jest.fn(async () => {});
  editing.registerField('a', { blur });
  await editing.suspend();
  expect(blur).toHaveBeenCalled();
  expect(dispatch).toHaveBeenCalledWith({ type:'blurEdit', uid:'a', title:'Typed' });
  dispatch.mockClear();
  editing.focusTitle('a');
  editing.submitTitle('a','Typed');
  editing.blurTitle('a','');
  editing.backspaceEmpty('a');
  editing.startEditing('a');
  expect(dispatch).not.toHaveBeenCalled();
  editing.resume();
  editing.startEditing('a');
  expect(dispatch).toHaveBeenCalled();
});

test('refresh removing a row during native blur cannot block Details on a live row', async () => {
  const store = new MemoryTodoStore('memory://test/a/');
  for (const uid of ['a', 'b']) {
    store.seed(uid, createTodoIcs({ uid, title: uid, tags: [], completed: false, sortOrder: 1 }, new Date()));
  }
  const controller = new TaskListController(store, store.listUrl);
  await controller.refresh();
  controller.dispatch({ type: 'startEditing', uid: 'a' });
  const { editing, drafts } = useKeyboardHandoff(controller, { current: { state: controller.getSnapshot().ui, rows: [] } });
  drafts.set('a', 'Removed');
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  editing.registerField('a', { blur: () => pending });
  const opening = editing.suspend();
  await store.deleteTodo((await store.getTodo(store.listUrl + 'a.ics'))!);
  await controller.refresh();
  release();
  expect(await opening).toBe(true);
  expect(drafts.has('a')).toBe(false);
  editing.resume();
  editing.startEditing('b');
  drafts.set('b', 'Live');
  expect(await editing.suspend()).toBe(true);
  expect(controller.getSnapshot().ui.tasks.b.title).toBe('Live');
  await controller.flush();
});

test('refused live edits block Details and retain the draft for retry', async () => {
  const state = { editingUid: 'a', tasks: { a: { title: 'A' } } };
  const dispatch = jest.fn(() => false);
  const controller = { dispatch, getSnapshot: () => ({ ui: state }) } as unknown as TaskListController;
  const { editing, drafts } = useKeyboardHandoff(controller, { current: { state, rows: [] } } as unknown as LatestList);
  drafts.set('a', 'Typed');
  expect(await editing.suspend()).toBe(false);
  expect(drafts.get('a')).toBe('Typed');
  dispatch.mockReturnValue(true);
  expect(await editing.suspend()).toBe(true);
  expect(drafts.has('a')).toBe(false);
});

test('Backspace waits for previous focus even when retiring blur arrives first',()=>{
  const state={editingUid:'b',tasks:{a:{title:'Alpha'},b:{title:''}}};
  const dispatch=jest.fn(()=>true);
  const controller={dispatch,getSnapshot:()=>({ui:state})} as unknown as TaskListController;
  const {editing}=useKeyboardHandoff(controller,{current:{state,rows:[{uid:'a'},{uid:'b'}]}} as unknown as LatestList);
  editing.backspaceEmpty('b');
  editing.blurTitle('b','');
  expect(dispatch).toHaveBeenCalledTimes(1);
  state.editingUid = 'a';
  editing.focusTitle('a');
  expect(dispatch).toHaveBeenLastCalledWith({type:'blurEdit',uid:'b',title:''});
});
