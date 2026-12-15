import { CalDavClient } from '../client';
import { CalDavTodoStore } from '../objects';

function store() {
  const client = new CalDavClient({ server: 'https://cloud.test', loginName: 'u', appPassword: 'p' });
  (client as unknown as { dav: unknown }).dav = { homeUrl: 'https://cloud.test/remote.php/dav/calendars/u/' };
  return new CalDavTodoStore(client);
}

describe('CalDavTodoStore', () => {
  it('refuses an update or delete without an ETag (no blind overwrite)', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    const url = 'https://cloud.test/remote.php/dav/calendars/u/personal/x.ics';
    await expect(store().updateTodo({ url, etag: '' }, 'x')).rejects.toThrow(/ETag/);
    await expect(store().deleteTodo({ url, etag: '' })).rejects.toThrow(/ETag/);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('writes to any list: the app has no write guard (scripts use scripts/lib/testScope.ts)', async () => {
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 204, headers: { etag: '"2"' } }));
    const url = 'https://cloud.test/remote.php/dav/calendars/u/personal/x.ics';
    await expect(store().updateTodo({ url, etag: '"1"' }, 'x')).resolves.toEqual({ etag: '"2"' });
    expect(fetchSpy).toHaveBeenCalledWith(
      url,
      expect.objectContaining({ method: 'PUT', headers: expect.objectContaining({ 'If-Match': '"1"' }) })
    );
    fetchSpy.mockRestore();
  });
});
