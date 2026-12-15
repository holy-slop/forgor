/**
 * Downloads the raw .ics of every task in the "Spike Test" list (exact bytes from GET) into
 * src/model/__tests__/fixtures/nextcloud/, for the round-trip tests. Refuses to write a fixture
 * that contains the server host or the login name (the repo is public).
 *
 *   npm run nc:fixtures
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseTodo } from '../src/model';
import { createCalDav } from '../src/data/caldav';
import { loadAccount } from './lib/localConfig';
import { findTestList, testScopedStore } from './lib/testScope';

const OUT = join(__dirname, '..', 'src', 'model', '__tests__', 'fixtures', 'nextcloud');

function slug(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'untitled';
}

async function main() {
  const account = loadAccount();
  const caldav = createCalDav(account);
  const dav = testScopedStore(caldav.todos, () => caldav.lists.listTaskLists()); // reads only, guarded anyway
  const test = findTestList(await caldav.lists.listTaskLists());
  if (!test) throw new Error('No "Spike Test" list');
  const host = new URL(account.server).host.toLowerCase();

  const objects = await dav.listTodos(test.url);
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  const used = new Set<string>();
  for (const listed of objects) {
    const obj = (await dav.getTodo(listed.url))!;
    const parsed = parseTodo(obj.ics);
    if (!parsed || parsed.task.title.startsWith('[it ')) continue;
    const lower = obj.ics.toLowerCase();
    if (lower.includes(host) || lower.includes(account.loginName.toLowerCase())) {
      throw new Error(`"${parsed.task.title}" mentions the server host or login name: not saving it as a fixture`);
    }
    let name = slug(parsed.task.title);
    while (used.has(name)) name += '-x';
    used.add(name);
    writeFileSync(join(OUT, `${name}.ics`), obj.ics);
    const props = [...new Set(obj.ics.split(/\r?\n/).map((l) => l.split(/[;:]/)[0]).filter((p) => /^[A-Z-]+$/.test(p)))];
    console.log(`${name}.ics  ${obj.ics.includes('\r\n') ? 'CRLF' : 'LF'}  ${props.join(' ')}`);
  }
  console.log(`${used.size} fixtures written.`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
