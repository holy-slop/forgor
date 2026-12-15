/**
 * R1 spike: a small line diff (LCS) for the "Save" debug view and the round-trip script.
 * Pure TypeScript, no platform imports.
 */
export type DiffLine = { op: ' ' | '-' | '+'; text: string };

export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.split('\n');
  const b = after.split('\n');
  // lcs[i][j] = length of the longest common subsequence of a[i..] and b[j..]
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ op: ' ', text: a[i] });
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      out.push({ op: '-', text: a[i++] });
    } else {
      out.push({ op: '+', text: b[j++] });
    }
  }
  while (i < a.length) out.push({ op: '-', text: a[i++] });
  while (j < b.length) out.push({ op: '+', text: b[j++] });
  return out;
}

/** Number of removed plus added lines. */
export function changedLineCount(before: string, after: string): number {
  return diffLines(before, after).filter((l) => l.op !== ' ').length;
}

/** Only the changed lines, `-`/`+` prefixed (and one line of context marker between hunks). */
export function formatDiff(before: string, after: string): string {
  const lines = diffLines(before, after);
  const out: string[] = [];
  let skipped = false;
  for (const l of lines) {
    if (l.op === ' ') {
      skipped = true;
      continue;
    }
    if (skipped && out.length > 0) out.push('…');
    skipped = false;
    out.push(`${l.op} ${JSON.stringify(l.text).slice(1, -1)}`);
  }
  return out.join('\n');
}
