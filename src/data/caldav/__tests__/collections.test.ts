import type { DAVCalendar } from 'tsdav';

import { MemoryListCollections } from '../../demo/collections';
import { OfflineError } from '../../errors';
import { CalDavClient } from '../client';
import { taskListInfoOf, CalDavCollections, listSlug } from '../collections';

const HOME = 'https://cloud.test/remote.php/dav/calendars/u/';

function calendar(url: string, displayName: unknown): DAVCalendar {
  return { url, displayName, components: ['VTODO'], calendarColor: '#FF9500', ctag: 'c1' } as DAVCalendar;
}

describe('taskListInfoOf', () => {
  it('keeps the server display name', () => {
    expect(taskListInfoOf(calendar(`${HOME}tasks/`, 'Spike Test'))).toEqual({
      url: `${HOME}tasks/`,
      displayName: 'Spike Test',
      serverDisplayName: 'Spike Test',
      readOnly: false,
      color: '#FF9500',
      ctag: 'c1',
    });
  });

  it('reads a CDATA display name', () => {
    expect(taskListInfoOf(calendar(`${HOME}tasks/`, { _cdata: 'Spike Test' }))).toMatchObject({
      displayName: 'Spike Test',
      serverDisplayName: 'Spike Test',
    });
  });

  it.each<[string, unknown]>([
    ['a missing', undefined],
    ['an empty', ''],
    ['a blank', '   '],
    ['an empty CDATA', { _cdata: '' }],
    ['a blank CDATA', { _cdata: ' \n ' }],
    ['a non-text', { foo: 'Spike Test' }],
  ])('%s display name: the slug is shown, but there is no server display name', (_, displayName) => {
    const info = taskListInfoOf(calendar(`${HOME}Spike%20Test/`, displayName));
    expect(info.displayName).toBe('Spike Test'); // presentation only
    expect(info.serverDisplayName).toBeUndefined(); // so scripts never treat it as "Spike Test"
  });

  it('shows a slug that is not valid percent-encoding as it is', () => {
    expect(taskListInfoOf(calendar(`${HOME}bad%E0%A4%A/`, undefined)).displayName).toBe('bad%E0%A4%A');
  });
});

it('normalizes calendar RGB and drops alpha', () => {
  const cal = calendar(HOME, 'List');
  expect(taskListInfoOf({ ...cal, calendarColor: '#abcdef80' }).color).toBe('#ABCDEF');
});

// Sanitized Sabre response shapes from B.0 and E.1/E.7.
const multi = (rows: string) => `<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav"
 xmlns:cs="http://calendarserver.org/ns/" xmlns:f="urn:forgor">${rows}</d:multistatus>`;
const stat = (props: string, code = 200) =>
  `<d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 ${code} Result</d:status></d:propstat>`;
const row = (slug: string, privilege = '', order = 7) => `<d:response><d:href>${HOME}${slug}/</d:href>${stat(`
 <d:resourcetype><d:collection/><cal:calendar/></d:resourcetype>
 <d:displayname><![CDATA[A & B]]></d:displayname>
 <cal:supported-calendar-component-set><cal:comp name="VEVENT"/><cal:comp name="VTODO"/></cal:supported-calendar-component-set>
 <x:calendar-color xmlns:x="http://apple.com/ns/ical/">#ff9500CC</x:calendar-color>
 <x:calendar-order xmlns:x="http://apple.com/ns/ical/">${order}</x:calendar-order>
 <cs:getctag>sync/98</cs:getctag><d:current-user-privilege-set><d:privilege>${privilege}</d:privilege></d:current-user-privilege-set>
`)}${stat('<f:list-icon>star</f:list-icon>', privilege ? 200 : 404)}</d:response>`;
const client = new CalDavClient({ server: new URL(HOME).origin, loginName: 'u', appPassword: 'fake' });
client.homeUrl = async () => HOME;
const lists = new CalDavCollections(client);
const original = global.fetch;
const send = jest.fn();
beforeEach(() => { global.fetch = send.mockReset(); });
afterEach(() => { global.fetch = original; });
const reply = (body: string, status = 207) => new Response(body || null, { status });

it('discovers active task calendars and privileges in one request', async () => {
  send.mockResolvedValue(reply(multi(row('shared') + row('tasks', '<d:write-content/>') +
    row('app-generated--deck') + row('events').replace('VTODO', 'VEVENT') +
    row('trash').replace('cal:calendar', 'd:deleted-calendar'))));
  const result = await lists.listTaskLists();
  expect(result).toHaveLength(2);
  expect(result[0].readOnly).toBe(true);
  expect(result[0].icon).toBeUndefined();
  expect(result[1]).toMatchObject({ displayName: 'A & B', readOnly: false, icon: 'star',
    color: '#FF9500', order: 7, ctag: 'sync/98' });
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][1].headers).toMatchObject({ Depth: '1', authorization: client.authorization });
  expect(send.mock.calls[0][1].body).toContain('f:list-icon');
});

it('skips invalid and out-of-home hrefs without dropping valid calendars', async () => {
  send.mockResolvedValue(reply(multi(row('../other/tasks') + row('bad%2fpath') +
    row('foreign').replace(HOME, 'https://other.test/') + row('tasks'))));
  expect((await lists.listTaskLists()).map(list => list.url)).toEqual([HOME + 'tasks/']);
});

it('creates after the last order with escaped text and unique safe slugs', async () => {
  expect(listSlug('☀')).toMatch(/^list-[a-z0-9]+$/);
  expect(listSlug('Same')).not.toBe(listSlug('Same'));
  send.mockResolvedValueOnce(reply(multi(row('old')))).mockResolvedValueOnce(reply('', 201))
    .mockResolvedValueOnce(reply('', 204))
    .mockImplementation(() => reply(multi(row(send.mock.calls[1][0].slice(HOME.length, -1), '<d:write/>'))));
  const list = await lists.createList({ displayName: 'A & <B>\u0001', color: '#abcdef', icon: 'star' });
  expect(list.url.slice(HOME.length)).toMatch(/^a-b-[a-z0-9]+\/$/);
  expect(list.icon).toBe('star');
  expect(send.mock.calls[2][0]).toBe(list.url);
  const patch = send.mock.calls[2][1];
  expect(patch.method).toBe('PROPPATCH');
  expect(patch.body).toContain('xmlns:f="urn:forgor"');
  expect(patch.body).toContain('<f:list-icon>star</f:list-icon>');
  expect(patch.body).not.toContain('displayname');
  const { body, method } = send.mock.calls[1][1];
  expect(method).toBe('MKCALENDAR');
  for (const value of ['<d:displayname>A &amp; &lt;B&gt;</d:displayname>', '#ABCDEFFF', 'name="VTODO"', '>8<', '>star<']) expect(body).toContain(value);
});

it('creates at a given slug and order without listing first; a taken slug rejects', async () => {
  send.mockResolvedValueOnce(reply('', 201))
    .mockImplementationOnce(() => reply(multi(row('my%20list', '<d:write/>', 5))))
    .mockResolvedValueOnce(reply('', 405));
  const list = await lists.createList({ displayName: 'Mine', color: '#abcdef', order: 5 }, 'my list');
  expect(list.url).toBe(HOME + 'my%20list/');
  expect(send.mock.calls[0][0]).toBe(HOME + 'my%20list/');
  expect(send.mock.calls[0][1].method).toBe('MKCALENDAR');
  expect(send.mock.calls[0][1].body).toContain('>5<');
  await expect(lists.createList({ displayName: 'Mine', order: 6 }, 'my list')).rejects.toMatchObject({ status: 405 });
});

it('demo lists create at a given slug and refuse a taken one', async () => {
  const created: string[] = [];
  const demo = new MemoryListCollections([], (url) => created.push(url));
  const list = await demo.createList({ displayName: 'New', order: 3 }, 'new-1');
  expect(list).toMatchObject({ url: 'memory://demo/new-1/', order: 3 });
  expect(created).toEqual([list.url]);
  await expect(demo.createList({ displayName: 'New' }, 'new-1')).rejects.toMatchObject({ status: 405 });
});

it('patches only given fields, checks every status, and deletes normally', async () => {
  const url = HOME + 'tasks/';
  send.mockResolvedValueOnce(reply(multi('<d:response>' + stat('<d:displayname/>') +
    stat('<f:list-icon/>', 403) + '</d:response>'))).mockResolvedValueOnce(reply('', 204));
  await expect(lists.updateList(url, { displayName: 'new', icon: undefined })).rejects.toMatchObject({status:403});
  const patch = send.mock.calls[0][1];
  expect(patch.method).toBe('PROPPATCH');
  expect(patch.body).toContain('<d:remove><d:prop><f:list-icon/>');
  expect(patch.body).not.toContain('calendar-color');
  await lists.deleteList(url);
  expect(send.mock.calls[1][1]).toMatchObject({ method: 'DELETE', headers: client.headers });
  expect(JSON.stringify(send.mock.calls[1])).not.toContain('No-Trashbin');
});

const hit = `<d:response><d:href>/remote.php/dav/calendars/u/tasks/ev.ics</d:href>${stat('<d:getetag>"1"</d:getetag>')}</d:response>`;

it('says what a listed calendar may hold', async () => {
  send.mockResolvedValue(reply(multi(row('mixed') + row('tasks').replace('<cal:comp name="VEVENT"/>', ''))));
  expect((await lists.listTaskLists()).map((list) => list.components)).toEqual([['VEVENT', 'VTODO'], ['VTODO']]);
});

it('asks for events and journal entries by address only', async () => {
  const url = HOME + 'tasks/';
  send.mockImplementation(async () => reply(multi('')));
  expect(await lists.holdsOther(url)).toBe(false);
  expect(send.mock.calls.map(([to, init]) => [to, init.method, init.headers.Depth])).toEqual([[url, 'REPORT', '1'], [url, 'REPORT', '1']]);
  const [events, journals] = send.mock.calls.map(([, init]) => init.body);
  expect(events).toContain('<c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"/></c:comp-filter>');
  expect(journals).toContain('<c:comp-filter name="VJOURNAL"/>');
  expect(events + journals).not.toContain('calendar-data');
});

it.each([['an event', [hit]], ['a journal entry', ['', hit]], ['a row without a readable status', ['<d:response><d:href>x</d:href></d:response>']]])(
  'a calendar with %s holds more than reminders', async (_name, answers) => {
    for (const rows of answers) send.mockResolvedValueOnce(reply(multi(rows)));
    expect(await lists.holdsOther(HOME + 'tasks/')).toBe(true);
  });

it.each([['no multistatus', () => reply('<html/>', 200)], ['an empty body', () => reply('', 207)], ['a refusal', () => reply('', 403)], ['a server error', () => reply('', 500)]])(
  'an answer that says nothing (%s) is a failure, not an empty calendar', async (_name, answer) => {
    send.mockImplementation(async () => answer());
    await expect(lists.holdsOther(HOME + 'tasks/')).rejects.toMatchObject({ name: 'HttpError' });
    send.mockReset();
    send.mockResolvedValueOnce(reply(multi(''))).mockResolvedValueOnce(answer());
    await expect(lists.holdsOther(HOME + 'tasks/')).rejects.toMatchObject({ name: 'HttpError' });
  });

it('a connection lost while an answer is read is offline, never an empty calendar or listing', async () => {
  send.mockImplementation(async () => Object.assign(reply('', 207), { text: async () => { throw new Error('java.net.SocketException: Connection reset'); } }));
  await expect(lists.holdsOther(HOME + 'tasks/')).rejects.toBeInstanceOf(OfflineError);
  await expect(lists.listTaskLists()).rejects.toBeInstanceOf(OfflineError);
  await expect(lists.deleteList(HOME + 'tasks/')).rejects.toBeInstanceOf(OfflineError);
});

it('rejects unsafe targets and maps authentication errors', async () => {
  await expect(lists.deleteList(HOME + '../')).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
  send.mockResolvedValue(reply('', 401));
  await expect(lists.listTaskLists()).rejects.toMatchObject({ name: 'AuthError' });
});

it('keeps demo lists isolated, sortable and editable', async () => {
  const demo = new MemoryListCollections([{ url: HOME, displayName: 'Shared', readOnly: true, order: 3 }]);
  const list = await demo.createList({ displayName: 'New', icon: 'star', color: '#abcdef' });
  expect(list).toMatchObject({ order: 4, icon: 'star', color: '#ABCDEF' });
  await demo.updateList(list.url, { order: 0, displayName: 'First', icon: undefined });
  expect((await demo.listTaskLists())[0]).toMatchObject({ displayName: 'First', icon: undefined });
  await expect(demo.updateList(HOME, { icon: 'star' })).rejects.toMatchObject({ status: 403 });
  await expect(demo.deleteList(HOME)).rejects.toMatchObject({ status: 403 });
  await demo.deleteList(list.url);
  expect(await demo.listTaskLists()).toHaveLength(1);
});

it('appends a list after zero-order calendars in CalDAV and unranked memory seeds', async () => {
  const names = ['Work', 'Reminders', 'Home', 'Groceries'];
  const seed = names.map(displayName => ({ displayName, url: HOME + displayName + '/', readOnly: false }));
  const xml = names.map(name => row(name, '<d:write/>', 0).replace('A & B', name)).join('');
  send.mockResolvedValueOnce(reply(multi(xml))).mockResolvedValueOnce(reply('', 201))
    .mockImplementation(() => {
      const slug = send.mock.calls[1][0].slice(HOME.length, -1);
      return reply(multi(xml + row(slug, '<d:write/>', 1).replace('A & B', 'Probe')));
    });
  for (const source of [new MemoryListCollections(seed), lists]) {
    const probe = await source.createList({ displayName: 'Probe' });
    const listed = await source.listTaskLists();
    const expected = [...seed.map(item => item.url).sort(), probe.url];
    expect(listed.map(item => item.url)).toEqual(expected);
    expect(listed.map(item => item.order)).toEqual([0, 0, 0, 0, 1]);
  }
  expect(send.mock.calls[0][1].method).toBe('PROPFIND');
  expect(send.mock.calls[1][1].method).toBe('MKCALENDAR');
  expect(send.mock.calls[1][1].body).toContain('calendar-order>1<');
});

it('breaks equal calendar orders and names by URL', async () => {
  send.mockResolvedValue(reply(multi(row('z') + row('a'))));
  expect((await lists.listTaskLists()).map(item => item.url)).toEqual([HOME + 'a/', HOME + 'z/']);
});

it('a list whose owner is someone else is shared with the user', async () => {
  const href = (name: string) => `<d:href>/remote.php/dav/principals/users/${name}/</d:href>`;
  const people = (owner: string) => stat(`<d:owner>${href(owner)}</d:owner><d:current-user-principal>${href('demo')}</d:current-user-principal>`) + '</d:response>';
  const shown = (name: string, owner: string) => row(name).replace('</d:response>', people(owner));
  send.mockResolvedValueOnce(reply(multi(shown('mine', 'demo') + shown('theirs', 'alex') + row('unsaid'))));
  const found = await lists.listTaskLists();
  expect(send.mock.calls[0][1].body).toContain('<d:owner/><d:current-user-principal/>');
  expect(found.map((list) => [list.url.slice(HOME.length), list.shared]).sort()).toEqual([['mine/', undefined], ['theirs/', true], ['unsaid/', undefined]]);
});
