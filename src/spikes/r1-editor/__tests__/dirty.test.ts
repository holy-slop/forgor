import { decideSave, isDirty } from '../dirty';
import { changedLineCount, diffLines, formatDiff } from '../diff';

describe('R1 dirty rule', () => {
  const original = '* a\n* b\n';
  const baseline = '- a\n- b'; // what the editor serializes right after loading

  it('is not dirty before the editor reported a baseline', () => {
    expect(isDirty(null, null)).toBe(false);
    expect(isDirty(null, '- a')).toBe(false);
  });

  it('writes nothing when the user did not change the document', () => {
    expect(isDirty(baseline, baseline)).toBe(false);
    expect(decideSave(original, baseline, baseline)).toEqual({ write: false, reason: 'untouched', markdown: original });
  });

  it('writes nothing before the editor loaded', () => {
    expect(decideSave(original, null, null)).toEqual({ write: false, reason: 'not-loaded', markdown: original });
  });

  it('writes the editor output after a real edit', () => {
    const current = '- a\n- b\n- c';
    expect(isDirty(baseline, current)).toBe(true);
    expect(decideSave(original, baseline, current)).toEqual({ write: true, reason: 'edited', markdown: current });
  });

  it('treats an edit that was undone as untouched', () => {
    expect(decideSave(original, baseline, '- a\n- b')).toMatchObject({ write: false, reason: 'untouched' });
  });
});

describe('R1 line diff', () => {
  it('marks removed and added lines', () => {
    expect(diffLines('a\nb\nc', 'a\nB\nc')).toEqual([
      { op: ' ', text: 'a' },
      { op: '-', text: 'b' },
      { op: '+', text: 'B' },
      { op: ' ', text: 'c' },
    ]);
  });

  it('counts changed lines', () => {
    expect(changedLineCount('a\nb', 'a\nb')).toBe(0);
    expect(changedLineCount('* a\n* b', '- a\n- b')).toBe(4);
    expect(changedLineCount('a', 'a\n')).toBe(1);
  });

  it('formats only the changed lines with a gap marker', () => {
    expect(formatDiff('a\nb\nc\nd', 'A\nb\nc\nD')).toBe('- a\n+ A\n…\n- d\n+ D');
  });
});
