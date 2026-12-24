import { statusLines } from '../statusLine';

/** C7: offline is a quiet status line, not an error banner; the device store's trouble stays said. */

test('offline says how many changes wait, or just "Offline" with nothing pending', () => {
  expect(statusLines({ offline: true, waiting: 3 })).toEqual(['Offline · 3 changes waiting']);
  expect(statusLines({ offline: true, waiting: 1 })).toEqual(['Offline · 1 change waiting']);
  expect(statusLines({ offline: true, waiting: 0 })).toEqual(['Offline']);
  expect(statusLines({ offline: false, waiting: 3 })).toEqual([]);
});

test("the device store's trouble comes first and shows online too", () => {
  const storage = "Saved changes for this list couldn't be read.";
  expect(statusLines({ offline: false, waiting: 2, storage })).toEqual([storage]);
  expect(statusLines({ offline: true, waiting: 2, storage })).toEqual([storage, 'Offline · 2 changes waiting']);
});
