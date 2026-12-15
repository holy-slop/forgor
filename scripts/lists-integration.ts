import { randomUUID } from 'node:crypto';

import { createCalDav, nextOrder, type TaskListInfo } from '../src/data/caldav';
import { authHeader } from '../src/data/account';
import { loadAccount } from './lib/localConfig';
import { assertTestList, assertTestName, TEST_PREFIX } from './lib/testScope';

async function main() {
  const account = loadAccount();
  const { lists } = createCalDav(account);
  const lookup = () => lists.listTaskLists();
  const name = `${TEST_PREFIX} ${randomUUID()}`;
  const renamed = name + ' renamed';
  const before = await lookup();
  const order = nextOrder(before);
  let url: string | undefined;
  let stage = 'create';

  async function checked(target: string) {
    const list = await assertTestList(lookup, target);
    if (list.serverDisplayName !== name && list.serverDisplayName !== renamed) throw new Error('Unexpected list');
    return list;
  }

  async function verify(expected: Partial<TaskListInfo>) {
    const actual = await checked(url!);
    for (const key of Object.keys(expected) as (keyof TaskListInfo)[]) {
      if (actual[key] !== expected[key]) throw new Error('Readback mismatch');
    }
    console.log(`${stage} passed`);
  }

  async function change(label: string, patch: Parameters<typeof lists.updateList>[1]) {
    stage = label;
    if (patch.displayName !== undefined) assertTestName(patch.displayName);
    const target = await checked(url!);
    await lists.updateList(target.url, patch);
    await verify(patch);
  }

  try {
    assertTestName(name);
    url = (await lists.createList({ displayName: name, color: '#FF9500', icon: 'star' })).url;
    await verify({ serverDisplayName: name, color: '#FF9500', icon: 'star', order, readOnly: false });
    await change('rename', { displayName: renamed });
    await change('recolour', { color: '#34C759' });
    await change('set icon', { icon: 'checklist' });
    await change('clear icon', { icon: undefined });
    await change('reorder', { order: 0 });
  } catch {
    console.error(`Failed at ${stage}`);
    process.exitCode = 1;
  }

  try {
    // Creation may have succeeded even if its follow-up PROPPATCH or PROPFIND failed.
    if (!url) {
      const matches = (await lookup()).filter(item => item.serverDisplayName === name &&
        !before.some(old => old.url === item.url));
      if (matches.length !== 1) throw new Error('Cannot confirm cleanup target');
      url = matches[0].url;
    }
    const target = await checked(url);
    const response = await fetch(target.url, {
      method: 'DELETE', redirect: 'error',
      headers: { authorization: authHeader(account), 'X-NC-CalDAV-No-Trashbin': '1' },
    });
    if (response.status !== 204 || (await lookup()).some(item => item.url === target.url)) {
      throw new Error('Cleanup failed');
    }
    console.log('Permanent cleanup passed');
  } catch {
    console.error('Failed at permanent cleanup. Check the throwaway list.');
    process.exitCode = 1;
  }
}

main().catch(() => {
  console.error('List integration failed. Check setup and throwaway list cleanup.');
  process.exitCode = 1;
});
