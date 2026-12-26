import { MOVED_AWAY, READ_ONLY_LIST } from '../messages';

test('the texts shared by the lists, moves and boards', () => {
  expect(READ_ONLY_LIST).toBe('This list is read-only.');
  expect(MOVED_AWAY).toBe('This task is no longer in this list.');
});
