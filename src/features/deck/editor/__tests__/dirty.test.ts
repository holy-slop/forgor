import { decideSave, isDirty } from '../dirty';

describe('dirty rule', () => {
  const original = '* a\n* b\n';
  const baseline = '- a\n- b\n'; // what the editor serializes right after loading

  it('is not dirty before the editor reported a baseline', () => {
    expect(isDirty(null, null)).toBe(false);
    expect(isDirty(null, '- a')).toBe(false);
    expect(isDirty('- a', null)).toBe(false);
  });

  it('writes nothing when the user did not change the document', () => {
    expect(isDirty(baseline, baseline)).toBe(false);
    expect(decideSave(original, baseline, baseline)).toEqual({ write: false, reason: 'untouched', markdown: original });
  });

  it('writes nothing before the editor loaded', () => {
    expect(decideSave(original, null, null)).toEqual({ write: false, reason: 'not-loaded', markdown: original });
    expect(decideSave(original, baseline, null)).toEqual({ write: false, reason: 'not-loaded', markdown: original });
  });

  it('writes the editor output after a real edit', () => {
    const current = '- a\n- b\n- c\n';
    expect(isDirty(baseline, current)).toBe(true);
    expect(decideSave(original, baseline, current)).toEqual({ write: true, reason: 'edited', markdown: current });
  });

  it('treats an edit that was undone as untouched and keeps the original text', () => {
    expect(decideSave(original, baseline, '- a\n- b\n')).toEqual({ write: false, reason: 'untouched', markdown: original });
  });

  it('writes an emptied description (clearing it is an edit)', () => {
    expect(decideSave(original, baseline, '')).toEqual({ write: true, reason: 'edited', markdown: '' });
  });

  it('works for the Markdown fallback field, whose baseline is the original', () => {
    expect(decideSave(original, original, original)).toMatchObject({ write: false, reason: 'untouched' });
    expect(decideSave(original, original, `${original}c\n`)).toMatchObject({ write: true });
  });
});
