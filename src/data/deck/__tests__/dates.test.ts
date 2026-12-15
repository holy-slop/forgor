import { fromDeckDate, normalizeColor, toDeckDate, toUtcInstant } from '../dates';

// The expectations are built with local Date constructors, so the tests hold in every time zone.
const local = (y: number, m: number, d: number, h: number, min: number, s = 0) =>
  new Date(y, m - 1, d, h, min, s).toISOString();

describe('toDeckDate (what Forgor sends)', () => {
  it('sends a date without a time as local 23:59 converted to UTC (Z)', () => {
    expect(toDeckDate('2026-03-01')).toBe(local(2026, 3, 1, 23, 59));
    expect(toDeckDate('2026-03-01')).toMatch(/Z$/);
  });

  it('sends a timed due as the same instant in UTC (Z), never with an offset', () => {
    expect(toDeckDate('2026-03-01T09:00:00.000Z')).toBe('2026-03-01T09:00:00.000Z');
    // Deck stores the digits of an offset and drops the offset (R3 E.5), so offsets are converted.
    expect(toDeckDate('2026-03-01T10:00:00+01:00')).toBe('2026-03-01T09:00:00.000Z');
  });

  it('rejects text that is not a date', () => {
    expect(() => toDeckDate('tomorrow')).toThrow(/date/i);
    expect(() => toDeckDate('2026-02-30')).toThrow(/date/i);
  });
});

describe('fromDeckDate (what Forgor reads)', () => {
  it('reads a due at local 23:59 as a date without a time', () => {
    expect(fromDeckDate(local(2026, 3, 1, 23, 59))).toBe('2026-03-01');
    expect(fromDeckDate(local(2026, 3, 1, 23, 59, 59))).toBe('2026-03-01');
  });

  it('reads any other time as a UTC instant in the model format', () => {
    expect(fromDeckDate('2026-03-01T09:00:00+00:00')).toBe('2026-03-01T09:00:00.000Z');
    expect(fromDeckDate(local(2026, 3, 1, 23, 58))).toBe(local(2026, 3, 1, 23, 58));
    expect(fromDeckDate(local(2026, 3, 2, 0, 0))).toBe(local(2026, 3, 2, 0, 0));
  });

  it('round-trips both kinds', () => {
    expect(fromDeckDate(toDeckDate('2026-12-31'))).toBe('2026-12-31');
    expect(fromDeckDate(toDeckDate('2026-12-31T08:30:00.000Z'))).toBe('2026-12-31T08:30:00.000Z');
  });

  it('treats missing or unreadable values as no date', () => {
    expect(fromDeckDate(null)).toBeNull();
    expect(fromDeckDate(undefined)).toBeNull();
    expect(fromDeckDate('')).toBeNull();
    expect(fromDeckDate('garbage')).toBeNull();
  });
});

describe('toUtcInstant', () => {
  it('converts any ISO instant to UTC with Z', () => {
    expect(toUtcInstant('2026-03-01T09:00:00+00:00')).toBe('2026-03-01T09:00:00.000Z');
    expect(toUtcInstant('2026-03-01T04:00:00-05:00')).toBe('2026-03-01T09:00:00.000Z');
    expect(toUtcInstant(null)).toBeNull();
    expect(toUtcInstant('nope')).toBeNull();
  });
});

describe('normalizeColor (Deck wants six hex digits without #)', () => {
  it('strips #, drops an alpha channel, expands short forms and upper-cases', () => {
    expect(normalizeColor('#ff9500')).toBe('FF9500');
    expect(normalizeColor('31cc7c')).toBe('31CC7C');
    expect(normalizeColor('#FF9500CC')).toBe('FF9500');
    expect(normalizeColor('#f90')).toBe('FF9900');
  });

  it('rejects anything else', () => {
    expect(() => normalizeColor('red')).toThrow(/colou?r/i);
    expect(() => normalizeColor('#12345')).toThrow(/colou?r/i);
  });
});
