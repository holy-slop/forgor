import { diff3Merge } from 'node-diff3';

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

/** Three-way merge of `mine` and `cloud` against their common `base`. */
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
    if (region.conflict) {
      hunks.push({
        kind: 'conflict',
        base: region.conflict.o.join(''),
        mine: region.conflict.a.join(''),
        cloud: region.conflict.b.join(''),
      });
      continue;
    }
    const text = region.ok.join('');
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
  if (unit === 'words') return `${mine} ${cloud}`;
  if (mine.endsWith('\n')) return mine + cloud;
  const eol = mine.includes('\r\n') || cloud.includes('\r\n') ? '\r\n' : '\n';
  return mine + eol + cloud;
}

/** Joins hunks; `choices` is indexed by conflict hunk order. 'both' is mine, then cloud. */
export function joinHunks(hunks: TextHunk[], choices: ('mine' | 'cloud' | 'both')[]): string {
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
    else out += both(hunk.mine, hunk.cloud, inferUnit(hunk));
  }
  return out;
}

// The hunk carries no unit; a conflict whose sides end in a line break came from line tokens.
function inferUnit(hunk: Extract<TextHunk, { kind: 'conflict' }>): TextUnit {
  return /\n$/.test(hunk.mine) || /\n$/.test(hunk.cloud) ? 'lines' : 'words';
}
