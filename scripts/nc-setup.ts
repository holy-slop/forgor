/**
 * Lists the account's task lists (names only) and, with --create, creates the one test list
 * "Spike Test" (MKCALENDAR, VTODO only) if it does not exist yet. Never touches other lists
 * (scripts/lib/testScope.ts refuses any other name).
 *
 *   npm run nc:setup              # show task lists, mark the test list
 *   npm run nc:setup -- --create  # create "Spike Test" if missing
 */
import { createCalDav } from '../src/data/caldav';
import { loadAccount } from './lib/localConfig';
import { createTestList, findTestList, TEST_LIST_NAME, TEST_LIST_SLUG } from './lib/testScope';

async function main() {
  const caldav = createCalDav(loadAccount());
  let lists = await caldav.lists.listTaskLists();
  const test = findTestList(lists);
  console.log(`Task lists (calendars with VTODO): ${lists.length}`);
  for (const l of lists) console.log(`  - ${l.displayName}${l === test ? '   <- test list (scripts write only here)' : ''}`);

  if (test) {
    console.log(`"${TEST_LIST_NAME}" exists.`);
    return;
  }
  if (!process.argv.includes('--create')) {
    console.log(`"${TEST_LIST_NAME}" does not exist. Run with --create to create it.`);
    return;
  }
  await createTestList(caldav.lists, TEST_LIST_NAME, TEST_LIST_SLUG);
  lists = await caldav.lists.listTaskLists();
  const created = findTestList(lists);
  if (!created) throw new Error('MKCALENDAR succeeded but the list is not listed as a VTODO calendar');
  console.log(`Created "${created.displayName}" (tasks only).`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
