import { deletePace } from '../lineEdit';

/** The pause before each Backspace, and how many characters it took. Gives `#` for a repeat. DeletePaceTest.kt has the same. */
function run(...steps: [pause: number, count: number][]) {
  let now = 1_700_000_000_000;
  let pace = '';
  return steps.map(([pause, count]) => {
    now += pause;
    pace = deletePace(pace, now, count);
    return pace.endsWith('h') ? '#' : '.';
  }).join('');
}

test('presses are told from a held key', () => {
  expect(run([0, 1], [170, 1], [200, 1], [160, 0])).toBe('....');
  expect(run([0, 1], [50, 1], [50, 0], [50, 0], [300, 0])).toBe('.###.');
  // The screen was busy for a moment.
  expect(run([0, 1], [50, 1], [200, 0], [50, 0])).toBe('.###');
  // UIKit's pace, after its first pause.
  expect(run([0, 1], [500, 1], [100, 1], [100, 0], [100, 0])).toBe('..###');
});

test('words are deleted more slowly', () => {
  expect(run([0, 1], [100, 1], [300, 5], [300, 1], [300, 4], [300, 0], [300, 0], [700, 0])).toBe('.######.');
  // All of it selected and deleted is no held key.
  expect(run([0, 12], [200, 0])).toBe('..');
});
