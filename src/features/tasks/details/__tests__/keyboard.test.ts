import type { TaskListController } from '../../../../data/taskListController';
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
