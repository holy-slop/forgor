import type { DAVCalendar } from 'tsdav';

import { taskListInfoOf } from '../collections';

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
