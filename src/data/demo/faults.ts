import { mergeText, tokenize, type TextUnit } from '../../model';

/**
 * What is left of demo mode's fault hooks (the Demo menu's network switch and scripted cloud
 * edits went with the account runtime; the sync engine brings them back): the text a cloud edit
 * writes so the three-way merge has to ask.
 */

const ADDED = 'Added in the cloud.';

/** A token with text (not only whitespace). */
const solid = (token: string) => token.trim() !== '';

/** The token as another device changed it: a word changes case, a line gets a note. */
function cloudToken(token: string, unit: TextUnit): string {
  if (unit === 'lines') {
    const [, text, end] = /^(.*?)(\r?\n)?$/s.exec(token)!;
    return `${text} (edited in the cloud)${end ?? ''}`;
  }
  if (token.toUpperCase() !== token) return token.toUpperCase();
  if (token.toLowerCase() !== token) return token.toLowerCase();
  return `(${token})`;
}

/**
 * A cloud version of `base` the three-way merge with `mine` can't settle (the editor asks): the
 * words or lines `mine` changed, changed differently. With `mine` equal to `base`, an addition at
 * the end, which merges.
 */
export function overlappingEdit(base: string, mine: string, unit: TextUnit): string {
  if (mine === base) {
    if (unit === 'words') return base ? `${base} (cloud)` : 'Cloud';
    return !base ? ADDED : base.endsWith('\n') ? base + ADDED : `${base}\n${ADDED}`;
  }
  const b = tokenize(base, unit);
  const m = tokenize(mine, unit);
  let from = 0;
  while (from < b.length && from < m.length && b[from] === m[from]) from++;
  let suffix = 0;
  while (suffix < b.length - from && suffix < m.length - from && b[b.length - 1 - suffix] === m[m.length - 1 - suffix]) suffix++;
  const to = b.length - suffix;
  const asks = (cloud: string) => cloud !== base && cloud !== mine && mergeText(base, mine, cloud, unit).merged === undefined;
  // The same change in the same place, its text changed: an edit or insertion meets one of its own.
  const mineChanged = m.slice(from, m.length - suffix);
  // Only whitespace changed: the cloud changes that whitespace too, with a word (or line) in it. A
  // word sits between mine's whitespace, which differs from the base's, so it replaces the same spot.
  const spaced = !mineChanged.some(solid);
  const put = mineChanged.map((t) =>
    solid(t) ? cloudToken(t, unit) : !spaced ? t : unit === 'words' ? `${t}(cloud)${t}` : `(cloud)${/\r?\n$/.exec(t)?.[0] ?? ''}`);
  const same = [...b.slice(0, from), ...put, ...b.slice(to)].join('');
  if (asks(same)) return same;
  // A removal: the removed words or lines are changed instead.
  const changed = b.map((t, i) => (i >= from && i < to && solid(t) ? cloudToken(t, unit) : t)).join('');
  if (asks(changed)) return changed;
  const all = b.map((t) => (solid(t) ? cloudToken(t, unit) : t)).join('');
  return all !== base && all ? all : unit === 'words' ? 'Cloud' : ADDED;
}
