import { act } from 'react';
import { createRoot } from 'test-renderer';

import { Sheet } from '../../../../modules/forgor-compose';
import { androidTree } from '../../../__tests__/helpers/androidTree';
import type { SmartListDefinition } from '../../../data/local';
import { withWorkspace } from '../../__tests__/helpers/withWorkspace';
import { workspaceHome } from '../../__tests__/helpers/workspaceSource';
import { SmartEditor } from '../SmartEditor';
import { CUSTOM, smartWorkspace } from './helpers/smartFixture';

/** The settings of a custom smart list in Compose: every condition, and what may go wrong. */

jest.mock('expo', () => jest.requireActual('../../../__tests__/helpers/androidTree').mockExpo());
jest.mock('../../../../modules/forgor-compose');

let root: ReturnType<typeof createRoot>;
let screen: ReturnType<typeof androidTree>;
let fx: Awaited<ReturnType<typeof smartWorkspace>>;
const close = jest.fn();
const saved = jest.fn<void, [SmartListDefinition]>();

beforeEach(async () => {
  fx = await smartWorkspace();
  root = createRoot();
  screen = androidTree(root);
});
afterEach(async () => {
  await act(async () => root.unmount());
  fx.workspace.dispose();
  jest.restoreAllMocks();
  [close, saved].forEach(mock => mock.mockReset());
});
const show = (item?: SmartListDefinition) => act(async () => root.render(withWorkspace(fx.workspace, (
  <Sheet isPresented onClose={close}>
    <SmartEditor services={workspaceHome(fx.workspace)} item={item} close={close} saved={saved} />
  </Sheet>
))));
const choose = async (name: string, value: string) => {
  await screen.press('filter-' + name);
  await screen.press(name + '-' + value);
};
const save = async () => {
  await screen.press('settings-save');
  return saved.mock.lastCall?.[0].filter;
};
const isChecked = (id: string) => (screen.modifier(id, 'toggleable') as { value?: boolean }).value;

test.each([
  ['any', undefined], ['today', { kind: 'today' }], ['overdue', { kind: 'overdue' }], ['next', { kind: 'next', days: 7 }],
  ['scheduled', { kind: 'scheduled' }], ['noDate', { kind: 'noDate' }],
] as const)('a new one by date: %s', async (date, filter) => {
  await show();
  await screen.type('settings-name', 'Mine');
  await choose('Date', date);
  expect((await save())?.date).toEqual(filter);
  expect(await save()).toMatchObject({ date: filter });
});

test('by time, tags and lists, all at once', async () => {
  await show(CUSTOM);
  await choose('Time', 'hasTime');
  await choose('Tags', 'all');
  await screen.press('filter-tags-0');
  await screen.press('filter-tags-1');
  await screen.press('filter-listIds-1');
  expect([isChecked('filter-tags-0'), isChecked('filter-tags-2'), isChecked('filter-listIds-1'), isChecked('filter-listIds-0')])
    .toEqual([true, false, true, false]);
  expect(screen.texts()).toContain('Lists · Selected');
  const filter = await save();
  expect(filter).toMatchObject({ date: { kind: 'next', days: 3 }, time: 'hasTime', listIds: [fx.ids.Work] });
  expect(filter?.tags?.mode).toBe('all');
  expect(filter?.tags?.values).toHaveLength(2);
});

test('the number of days has to be one', async () => {
  await show(CUSTOM);
  const kept = () => root.container.queryAll(i => Array.isArray(i.props.modifiers) && i.props.modifiers.some((m: { $type: string; active?: boolean }) => m.$type === 'keepVisible' && m.active));
  // Else the page opens scrolled down to it.
  expect(kept()).toHaveLength(0);
  // The field's place among its siblings, all the way up: if one changes, it loses focus and keyboard.
  const places = () => {
    const found: number[] = [];
    for (let i = screen.get('filter-days'); i.parent; i = i.parent) found.push(i.parent.children.indexOf(i));
    return found;
  };
  const before = places();
  await screen.type('filter-days', '0');
  expect(places()).toEqual(before);
  expect(screen.get('filter-days-error').props.text).toBe('Enter 1 to 9999 days.');
  await save();
  expect(saved).not.toHaveBeenCalled();
  await screen.type('filter-days', '14');
  expect(screen.texts()).not.toContain('Enter 1 to 9999 days.');
  expect((await save())?.date).toEqual({ kind: 'next', days: 14 });
});

test('a list that is gone and a saved range can be kept or taken out', async () => {
  const range = { kind: 'range' as const, start: '2026-12-01', end: '2026-12-24' };
  await show({ ...CUSTOM, filter: { includeCompleted: false, date: range, listIds: ['gone', fx.ids.Home] } });
  expect(screen.texts()).toEqual(expect.arrayContaining(['Unavailable list 1', '2026-12-01 – 2026-12-24']));
  await screen.press('filter-listIds-4');
  expect(screen.texts()).not.toContain('Unavailable list 1');
  expect(await save()).toMatchObject({ date: range, listIds: [fx.ids.Home] });
});

test('changed filters ask before a swipe or Back discards them, those changed back do not', async () => {
  await show(CUSTOM);
  await screen.press('filter-tags-0');
  for (const leave of [() => screen.leaveSheet('swipe'), () => screen.back()]) {
    await leave();
    expect(screen.texts()).toContain('Discard changes?');
    await screen.press('settings-cancel-keep');
  }
  expect(close).not.toHaveBeenCalled();
  await screen.press('filter-tags-0');
  await screen.leaveSheet('swipe');
  expect(screen.texts()).not.toContain('Discard changes?');
  expect(close).toHaveBeenCalledTimes(1);
});

test('it stays open when it could not be saved', async () => {
  await show(CUSTOM);
  jest.spyOn(fx.workspace.meta, 'setSmartLists').mockRejectedValueOnce(new Error('disk'));
  await choose('Date', 'any');
  await save();
  expect(screen.texts()).toContain('Could not save this Smart List. Try again.');
  expect(saved).not.toHaveBeenCalled();
  expect(await save()).not.toHaveProperty('date', expect.anything());
});
