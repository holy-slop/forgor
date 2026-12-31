/**
 * Deck dates and colours on the wire.
 *
 * Deck has no all-day due: every `duedate` is an instant. It also stores the digits of an offset
 * and drops the offset (R3 E.5), so Forgor always sends UTC with Z. A due without a time is written
 * as local 23:59 (what the Deck web UI does for a date choice), and a due that falls on local 23:59
 * is read back as a date without a time ("YYYY-MM-DD", the task model's all-day format, see
 * src/model/due.ts). Timed dues are UTC ISO instants as `Date#toISOString` writes them.
 */

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

const pad = (n: number) => String(n).padStart(2, '0');

/** A due in the model's format ("YYYY-MM-DD" or an ISO instant) -> the UTC instant Deck stores. */
export function toDeckDate(due: string): string {
  const m = DATE_ONLY.exec(due);
  if (m) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const endOfDay = new Date(y, mo - 1, d, 23, 59, 0, 0);
    if (endOfDay.getFullYear() !== y || endOfDay.getMonth() !== mo - 1 || endOfDay.getDate() !== d) {
      throw new Error('Not a valid due date');
    }
    return endOfDay.toISOString();
  }
  const instant = new Date(due);
  if (!/^\d{4}-\d{2}-\d{2}T/.test(due) || Number.isNaN(instant.getTime())) throw new Error('Not a valid due date');
  return instant.toISOString();
}

/** A Deck due (ISO instant, any offset) -> "YYYY-MM-DD" when it is local 23:59, else a UTC instant. */
export function fromDeckDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  if (d.getHours() === 23 && d.getMinutes() === 59) {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  return d.toISOString();
}

/** Any ISO instant -> the same instant in UTC with Z; null for missing or unreadable values. */
export function toUtcInstant(value: string | null | undefined): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** The colour of a label that has none, on the wire: grey. Deck doesn't take one without. */
export const NO_LABEL_COLOR = '8E8E93';

/** "#rgb", "#rrggbb" or "#rrggbbaa" (with or without #) -> "RRGGBB" (alpha dropped). */
export function normalizeColor(input: string): string {
  let hex = input.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(hex)) hex = [...hex].map((c) => c + c).join('');
  if (/^[0-9a-f]{8}$/i.test(hex)) hex = hex.slice(0, 6);
  if (!/^[0-9a-f]{6}$/i.test(hex)) throw new Error('Not a valid colour (expected six hex digits)');
  return hex.toUpperCase();
}
