import ICAL from 'ical.js';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

type JCalProp = [string, Record<string, unknown>, string, ...unknown[]];
type JCalComp = [string, JCalProp[], JCalComp[]];

/** Path inside the calendar, e.g. "vcalendar/vtodo[0]", plus a property's name. */
export interface PropChange {
  path: string;
  name: string;
  before: string[];
  after: string[];
}

function key(comp: JCalComp, index: number): string {
  const recur = comp[1].find((p) => p[0] === 'recurrence-id');
  return `${comp[0]}[${recur ? `rid=${JSON.stringify(recur[3])}` : index}]`;
}

function walk(comp: JCalComp, path: string, out: Map<string, Map<string, string[]>>) {
  const props = new Map<string, string[]>();
  for (const p of comp[1]) {
    const list = props.get(p[0]) ?? [];
    list.push(JSON.stringify(p));
    props.set(p[0], list);
  }
  out.set(path, props);
  const counts = new Map<string, number>();
  for (const child of comp[2]) {
    const n = counts.get(child[0]) ?? 0;
    counts.set(child[0], n + 1);
    walk(child, `${path}/${key(child, n)}`, out);
  }
}

function index(ics: string) {
  const out = new Map<string, Map<string, string[]>>();
  walk(ICAL.parse(ics) as JCalComp, 'vcalendar', out);
  return out;
}

/**
 * Semantic diff of two iCalendar texts: which properties (per component) differ after parsing.
 * Folding, line endings and parameter quoting don't count; values and parameters do.
 */
export function semanticDiff(a: string, b: string): PropChange[] {
  const ia = index(a);
  const ib = index(b);
  const changes: PropChange[] = [];
  for (const path of new Set([...ia.keys(), ...ib.keys()])) {
    const pa = ia.get(path) ?? new Map<string, string[]>();
    const pb = ib.get(path) ?? new Map<string, string[]>();
    if (!ia.has(path) || !ib.has(path)) {
      changes.push({ path, name: '(component)', before: ia.has(path) ? ['present'] : [], after: ib.has(path) ? ['present'] : [] });
      continue;
    }
    for (const name of new Set([...pa.keys(), ...pb.keys()])) {
      const before = pa.get(name) ?? [];
      const after = pb.get(name) ?? [];
      if (JSON.stringify(before) !== JSON.stringify(after)) changes.push({ path, name, before, after });
    }
  }
  return changes;
}

/** Upper-case property names that changed, sorted (for compact assertions). */
export function changedNames(a: string, b: string): string[] {
  return [...new Set(semanticDiff(a, b).map((c) => c.name.toUpperCase()))].sort();
}

export function loadFixtures(dir: string): { name: string; ics: string }[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.ics'))
    .sort()
    .map((name) => ({ name, ics: readFileSync(join(dir, name), 'utf8') }));
}
