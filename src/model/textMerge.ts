import { diff3Merge, diffIndices } from 'node-diff3';

export type TextUnit = 'words' | 'lines';
export type TextHunk =
  | { kind: 'ok'; text: string }
  | { kind: 'conflict'; base: string; mine: string; cloud: string };
/** `merged` is undefined when any hunk is a conflict. */
export interface TextMergeResult {
  merged: string | undefined;
  hunks: TextHunk[];
}

/** Words: runs of non-whitespace and runs of whitespace. Lines: each line with its '\n' or '\r\n'. */
export function tokenize(text: string, unit: TextUnit): string[] {
  const pattern = unit === 'words' ? /\s+|\S+/g : /[^\n]*\n|[^\n]+/g;
  return text.match(pattern) ?? [];
}

/** One side's change inside a region: base tokens [start, end) became `tokens` (start = end: an insertion). */
interface Change {
  start: number;
  end: number;
  tokens: string[];
}

function changes(base: readonly string[], side: readonly string[]): Change[] {
  return diffIndices(base, side).map((d) => ({
    start: d.buffer1[0],
    end: d.buffer1[0] + d.buffer1[1],
    tokens: d.buffer2Content,
  }));
}

/**
 * Two changes clash when they change the same base tokens, insert at the same spot, or one
 * inserts strictly inside the tokens the other changed (there is no place for it then).
 */
function clash(a: Change, b: Change): boolean {
  const insertA = a.start === a.end;
  const insertB = b.start === b.end;
  if (insertA && insertB) return a.start === b.start;
  if (insertA) return b.start < a.start && a.start < b.end;
  if (insertB) return a.start < b.start && b.start < a.end;
  return a.start < b.end && b.start < a.end;
}

/**
 * diff3 makes one conflict region of changes that touch (e.g. neighbouring lines). When the base
 * tokens mine changed and those the cloud changed are disjoint, both apply: the merged tokens, or
 * undefined when any two changes clash.
 */
function mergeDisjoint(base: readonly string[], mine: readonly string[], cloud: readonly string[]): string[] | undefined {
  const ours = changes(base, mine);
  const theirs = changes(base, cloud);
  if (ours.some((a) => theirs.some((b) => clash(a, b)))) return undefined;
  // In base order; at the same spot an insertion goes before the change of the tokens there.
  const all = [...ours, ...theirs].sort((a, b) => a.start - b.start || (a.end - a.start) - (b.end - b.start));
  const out: string[] = [];
  let at = 0;
  for (const change of all) {
    out.push(...base.slice(at, change.start), ...change.tokens);
    at = change.end;
  }
  out.push(...base.slice(at));
  return out;
}

/**
 * Three-way merge of `mine` and `cloud` against their common `base`. Changes merge unless they
 * change the same base tokens or insert at the same spot: changes on neighbouring lines or words,
 * which diff3 puts in one region, merge too.
 */
export function mergeText(
  base: string,
  mine: string,
  cloud: string,
  unit: TextUnit,
): TextMergeResult {
  const regions = diff3Merge(tokenize(mine, unit), tokenize(base, unit), tokenize(cloud, unit), {
    excludeFalseConflicts: true,
  });
  const hunks: TextHunk[] = [];
  for (const region of regions) {
    const resolved = region.conflict && mergeDisjoint(region.conflict.o, region.conflict.a, region.conflict.b);
    if (region.conflict && !resolved) {
      hunks.push({
        kind: 'conflict',
        base: region.conflict.o.join(''),
        mine: region.conflict.a.join(''),
        cloud: region.conflict.b.join(''),
      });
      continue;
    }
    const text = (resolved || region.ok || []).join('');
    if (!text) continue;
    const last = hunks[hunks.length - 1];
    if (last?.kind === 'ok') last.text += text;
    else hunks.push({ kind: 'ok', text });
  }
  const conflicted = hunks.some((h) => h.kind === 'conflict');
  return {
    merged: conflicted ? undefined : hunks.map((h) => (h.kind === 'ok' ? h.text : '')).join(''),
    hunks,
  };
}

function both(mine: string, cloud: string, unit: TextUnit): string {
  if (!mine) return cloud;
  if (!cloud) return mine;
  if (unit === 'words') {
    return /\s$/.test(mine) || /^\s/.test(cloud) ? mine + cloud : `${mine} ${cloud}`;
  }
  if (/\n$/.test(mine)) return mine + cloud;
  const eol = mine.includes('\r\n') || cloud.includes('\r\n') ? '\r\n' : '\n';
  return mine + eol + cloud;
}

/** Joins hunks; `choices` is indexed by conflict hunk order. 'both' is mine, then cloud. */
export function joinHunks(
  hunks: TextHunk[],
  choices: ('mine' | 'cloud' | 'both')[],
  unit: TextUnit,
): string {
  let index = 0;
  let out = '';
  for (const hunk of hunks) {
    if (hunk.kind === 'ok') {
      out += hunk.text;
      continue;
    }
    const choice = choices[index++] ?? 'mine';
    if (choice === 'mine') out += hunk.mine;
    else if (choice === 'cloud') out += hunk.cloud;
    else out += both(hunk.mine, hunk.cloud, unit);
  }
  return out;
}
