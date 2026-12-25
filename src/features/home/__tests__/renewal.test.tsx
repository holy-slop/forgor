import { act } from 'react';
import { createRoot } from 'test-renderer';
import { AccountRuntime } from '../../../data/accountRuntime';
import { authHeader } from '../../../data/account';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { useHome } from '../useHome';
import { accountSourceFor } from '../../../accountStoreSource';
import type { DeckBoard } from '../../../data/deck';

const account = { server: 'https://example.test', loginName: 'user', appPassword: 'first' };
const renewed = { ...account, appPassword: 'second' };
const tick = () => new Promise(resolve => setImmediate(resolve));
function discovery(path: string) {
  return new Response(`<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
    <d:response><d:href>${path}</d:href><d:propstat><d:status>HTTP/1.1 200 OK</d:status><d:prop>
      <d:current-user-principal><d:href>/principal/</d:href></d:current-user-principal>
      <c:calendar-home-set><d:href>/</d:href></c:calendar-home-set>
    </d:prop></d:propstat></d:response></d:multistatus>`,
  { status: 207, headers: { 'Content-Type': 'application/xml' } });
}

const listing = () => new Response(`<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  ${['A', 'B'].map(name => `<d:response><d:href>/${name}/</d:href><d:propstat>
    <d:status>HTTP/1.1 200 OK</d:status><d:prop><d:displayname>${name}</d:displayname>
    <d:resourcetype><c:calendar/></d:resourcetype>
    <c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set>
    <d:current-user-privilege-set><d:privilege><d:write/></d:privilege></d:current-user-privilege-set>
    </d:prop></d:propstat></d:response>`).join('')}</d:multistatus>`, { status: 207 });

it.each(['cold launch', 'list save', 'reorder'])('resumes Home after expiry during %s', async scenario => {
  const root = createRoot();
  const local = new MemoryKeyValueStore();
  const patches: string[] = [];
  let revoked = scenario === 'cold launch';
  const reads: string[] = [];
  const runtime = new AccountRuntime(account, { local, meta: new LocalMeta(local) }, jest.fn(), async (url, init) => {
    if (init?.method === 'PROPPATCH') {
      patches.push(String(init.body).includes('calendar-order') ? String(url) :
        String(init.body).includes('displayname') ? 'name' : 'icon');
      if (patches.length === 2) revoked = true;
    }
    if (revoked && new Headers(init?.headers).get('authorization') !== authHeader(renewed)) return new Response(null, { status: 401 });
    if (init?.method === 'PROPPATCH') return new Response(null, { status: 204 });
    const path = new URL(String(url)).pathname;
    if (init?.method === 'REPORT') {
      reads.push(path);
      return new Response('<d:multistatus xmlns:d="DAV:"/>', { status: 207, headers: { 'Content-Type': 'application/xml' } });
    }
    if (init?.method === 'PROPFIND' && path !== '/') {
      reads.push(path);
      return discovery(path);
    }
    if (init?.method === 'PROPFIND') { reads.push('lists'); return listing(); }
    if (String(url).includes('upcoming')) {
      reads.push('due');
      return new Response(JSON.stringify({ ocs: { data: {} } }));
    }
    reads.push('boards');
    return new Response(JSON.stringify([{ id: 1, title: 'Board', color: '123456', labels: [] }]));
  });
  const boardController = (b: DeckBoard) => runtime.boardController(b.id, b);
  let view!: ReturnType<typeof useHome>;
  const { store, deck, meta, boards, sync } = runtime;
  const services = { store, account: accountSourceFor(store), deck, meta, boards, sync };
  function Home() {
    view = useHome(services, true, boardController);
    return null;
  }
  try {
    await act(async () => { root.render(<Home />); });
    await act(async () => { await tick(); });
    await act(async () => {
      if (scenario === 'list save') void view.save({ kind: 'List', item: view.calendars[0] },
        { name: 'Edited', color: '#123456', icon: 'star', listUrls: [] });
      if (scenario === 'reorder') view.move([0], 2);
      await tick();
    });
    await act(async () => {
      expect(runtime.resume(renewed)).toBe(true);
      await tick();
    });
    if (scenario === 'cold launch') expect(reads.sort()).toEqual([
      '/A/', '/B/', '/principal/', '/remote.php/dav/', 'boards', 'due', 'lists',
    ]);
    if (scenario === 'list save') expect(patches).toEqual(['name', 'icon', 'icon']);
    // The new orders are queued together and sent list by list: the one cut off by expiry goes again.
    if (scenario === 'reorder') expect(patches).toEqual(['/A/', '/B/', '/B/'].map(path => account.server + path));
    expect(view.calendars).toHaveLength(2);
    expect(runtime.boards.getSnapshot().boards).toEqual([expect.objectContaining({ title: 'Board' })]);
    expect(view.snapshot.listErrors).toEqual({});
    expect(view.error).toBe('');
    expect(view.snapshot.error).toBeUndefined();
    expect(view.snapshot.dueItemsError).toBeUndefined();
    expect(view.busy).toBe(false);
  } finally {
    await act(async () => { root.unmount(); });
    runtime.dispose();
  }
});
