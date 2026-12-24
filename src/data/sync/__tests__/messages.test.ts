import { PERSIST_FAILED, READ_ONLY_LIST } from '../messages';

test('the texts shared by the lists, moves and boards', () => {
  expect(PERSIST_FAILED).toBe("Changes couldn't be saved on this device.");
  expect(READ_ONLY_LIST).toBe('This list is read-only.');
});
