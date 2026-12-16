import { syncStatus } from '../TaskListToolbar';

jest.mock('@expo/ui/swift-ui', () => ({}));
jest.mock('@expo/ui/swift-ui/modifiers', () => ({}));
jest.mock('../../../ui/theme', () => ({ secondaryText: '#999' }));


const snap = (titles: string[]) =>
  ({
    loading: false,
    pending: 0,
    readOnly: false,
    ui: { tasks: Object.fromEntries(titles.map((title, i) => ['t' + i, { title }])) },
  }) as never;

test('singular and plural task counts, drafts excluded', () => {
  expect(syncStatus(snap(['a']))).toBe('1 task · saved');
  expect(syncStatus(snap(['a', 'b', '']))).toBe('2 tasks · saved');
  expect(syncStatus(snap([]))).toBe('0 tasks · saved');
});

test('pending work that waits on the user is "not saved", not "Saving"', () => {
  const base = { loading: false, readOnly: false, ui: { tasks: {} } };
  expect(syncStatus({ ...base, pending: 1, waiting: 1 } as never)).toBe('1 not saved');
  expect(syncStatus({ ...base, pending: 3, waiting: 1 } as never)).toBe('Saving 2… · 1 not saved');
  expect(syncStatus({ ...base, pending: 2, waiting: 0 } as never)).toBe('Saving 2…');
});
