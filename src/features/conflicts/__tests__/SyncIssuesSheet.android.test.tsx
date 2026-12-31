import { act, type ComponentType } from 'react';
import { createRoot } from 'test-renderer';

import { androidTree } from '../../../__tests__/helpers/androidTree';
import { createDemoServer } from '../../../data/demo/server';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { flakyStore } from '../../../data/store/__tests__/fixtures';
import type { StorageIssue, StorageIssues } from '../../../data/store/localStore';
import {
  CONFLICT_KINDS, CONFLICT_OBJECTS, CONFLICT_REASONS, ResolutionRefused, type Conflict, type ConflictCenter, type Resolution,
} from '../../../data/sync/conflicts';
import { MemorySyncStore } from '../../../data/sync/store';
import type { Timers } from '../../../data/timers';
import { Workspace } from '../../../data/workspace';
import { copyText } from '../../../platform/clipboard';
import { editingActivity } from '../../../ui/editingActivity';
import { SyncIssuesSheet } from '../SyncIssuesSheet';
import { useConflictPrompt } from '../useConflictPrompt';
import { MOVING_ON } from './helpers/movingOn';

/**
 * Sync Issues in Compose. What a row says and offers is held against iOS's own rows, for every conflict of
 * the demo and every kind there can be: an answer can discard what somebody wrote.
 */

jest.mock('expo', () => jest.requireActual('../../../__tests__/helpers/androidTree').mockExpo());
jest.mock('../../../../modules/forgor-compose');
jest.mock('../../../platform/clipboard', () => ({ copyText: jest.fn(async () => true) }));
// For iOS's rows only.
jest.mock('@expo/ui/swift-ui', () => new Proxy({}, { get: (_, name: string) => name }));
jest.mock('@expo/ui/swift-ui/modifiers', () => new Proxy({}, {
  get: (_, name: string) => (...args: unknown[]) => ({ name, args }),
}));

type RowProps = Parameters<typeof import('../ConflictRow.android').ConflictRow>[0];
const { ConflictRow: IosRow } = jest.requireActual<{ ConflictRow: ComponentType<RowProps> }>('../ConflictRow.tsx');
type StorageRowProps = Parameters<typeof import('../StorageIssueRow.android').StorageIssueRow>[0];
const { StorageIssueRow: IosStorageRow } = jest.requireActual<{ StorageIssueRow: ComponentType<StorageRowProps> }>('../StorageIssueRow.tsx');

const ERROR = '#B3261E';
const idle: Timers = { set: () => () => undefined };
const NOW = new Date(2026, 11, 15, 12, 0);

let root: ReturnType<typeof createRoot>;
let screen: ReturnType<typeof androidTree>;
const cleanUp: (() => unknown)[] = [];
afterEach(async () => {
  for (const undo of cleanUp.splice(0).reverse()) await undo();
  jest.clearAllMocks();
});

const base = (id: string, extra: Partial<Conflict>): Conflict => ({
  id, owner: { kind: 'list', id: 'w' }, kind: 'fields',
  object: { type: 'task', key: id, title: 'Task ' + id, where: 'Work' }, detectedAt: '2026-12-24T10:00:00.000Z', ...extra,
});
const KEEP = [{ id: 'delete', label: 'Delete Anyway' }, { id: 'keep', label: 'Keep Cloud Version' }];
const deleted = (id: string, extra: Partial<Conflict> = {}) => base(id, { kind: 'deletedEdited', options: KEEP, ...extra });
const url = (mine: string, cloud: string) => [{ field: 'url', label: 'URL', type: 'scalar' as const, base: undefined, mine, cloud }];

/** A center that keeps the given conflicts; `resolve` removes one, after what `during` waits for. */
function fakeCenter(initial: Conflict[], during: (id: string) => Promise<void> | void = () => {}) {
  const listeners = new Set<() => void>();
  let snapshot = { conflicts: initial as readonly Conflict[], loaded: true };
  const set = (change: (all: readonly Conflict[]) => readonly Conflict[]) => {
    snapshot = { ...snapshot, conflicts: change(snapshot.conflicts) };
    for (const listener of [...listeners]) listener();
  };
  return {
    subscribe: (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener)),
    getSnapshot: () => snapshot,
    set,
    resolve: jest.fn(async (id: string, _resolution: Resolution) => {
      await during(id);
      set(all => all.filter(c => c.id !== id));
    }),
  };
}

async function show(center: ReturnType<typeof fakeCenter> | ConflictCenter, storage?: StorageIssues, taskTitle?: (list: string, uid: string) => string | undefined) {
  root = createRoot();
  screen = androidTree(root);
  const render = (isPresented: boolean) => root.render(
    <SyncIssuesSheet center={center} storage={storage} isPresented={isPresented} onClose={onClose} taskTitle={taskTitle} />);
  const onClose = jest.fn(() => render(false));
  await act(async () => render(true));
  const mounted = root;
  cleanUp.push(() => act(async () => mounted.unmount()));
  return Object.assign(onClose, { reopen: () => act(async () => render(true)) });
}
const isOpen = () => screen.all('Sheet').length > 0;
const open = (id: string) => screen.press('conflict-option-' + id);
async function choose(id: string, option: string) {
  await open(id);
  await screen.press(`conflict-option-${id}-${option}`);
}
const canApply = () => screen.isEnabled('conflict-done');
/** The ids of the rows, in order. */
const rows = () => screen.testIDs().filter(id => /^(conflict-section|storage-issue)-/.test(id));

interface Said { header?: string; lines: string[]; items: { id: string; label: string; red: boolean; chosen: boolean }[] }

/** A row as Compose has it: its lines, and its menu's header line and items in order. */
function androidRow(id: string, prefix: 'conflict' | 'storage' = 'conflict'): Said {
  const menu = screen.all('DropdownMenuView').find(m => m.queryAll(i => i === screen.get(`${prefix}-option-${id}`)).length > 0)!;
  const ids = screen.testIDs().filter(item => item.startsWith(`${prefix}-option-${id}-`) || item === 'conflict-copy-' + id);
  return {
    header: menu.queryAll(i => i.type === 'TextView').map(i => String(i.props.text)).find(text => text.endsWith('.')),
    lines: screen.texts(prefix === 'conflict' ? 'conflict-section-' + id : 'storage-issue-' + id),
    items: ids.map(item => ({
      id: item, label: screen.texts(item)[0], red: screen.get(item).props.elementColors?.textColor === ERROR,
      chosen: screen.modifier(item, 'spoken')?.selected === true,
    })),
  };
}

/** The same row as iOS shows it. */
async function iosRow(row: React.ReactElement): Promise<Said> {
  const ios = createRoot();
  await act(async () => ios.render(row));
  const all = (type: string) => ios.container.queryAll(i => i.type === type);
  const said = {
    header: all('Section')[0]?.props.title as string | undefined,
    lines: all('VStack')[0].queryAll(i => i.type === 'Text').map(i => String(i.props.children)),
    items: all('Button').map(({ props }) => ({
      id: props.testID, label: props.label, red: props.role === 'destructive', chosen: props.systemImage === 'checkmark',
    })),
  };
  await act(async () => ios.unmount());
  return said;
}
const iosConflict = (conflict: Conflict, extra: Partial<RowProps> = {}) => iosRow(<IosRow conflict={conflict} draft={{}} onDraft={() => {}} {...extra} />);

async function demo() {
  const records = new MemorySyncStore();
  const server = await createDemoServer({ now: () => NOW, records, timers: idle });
  const workspace = new Workspace({ records, meta: new LocalMeta(new MemoryKeyValueStore()), now: () => NOW.toISOString(), timers: idle });
  cleanUp.push(() => workspace.dispose(), () => workspace.disconnect());
  await workspace.start();
  await workspace.connect(server.adapter, { account: server.account });
  await server.seedConflicts(workspace);
  return workspace;
}

describe('the same choices as on iOS', () => {
  test('for every conflict of the demo, which has one of every kind', async () => {
    const workspace = await demo();
    const { conflicts } = workspace.conflicts.getSnapshot();
    expect(new Set(conflicts.map(c => c.kind))).toEqual(new Set(CONFLICT_KINDS));
    const taskTitle = (list: string, uid: string) => workspace.task(list, uid)?.title;
    await show(workspace.conflicts, workspace, taskTitle);
    expect(rows()).toHaveLength(conflicts.length);
    for (const conflict of conflicts) {
      const row = androidRow(conflict.id);
      expect(row).toEqual(await iosConflict(conflict));
      expect(row.items.length).toBeGreaterThanOrEqual(1);
    }
  });

  test('the demo\'s rows, options and red ones, written out', async () => {
    const workspace = await demo();
    await show(workspace.conflicts, workspace);
    const table = rows().map(row => {
      const { lines: [title, subtitle], items } = androidRow(row.replace('conflict-section-', ''));
      // The dates of `fields` depend on the time zone of the test.
      return `${title} | ${subtitle} | ${items.map(i => (i.red ? '!' : '') + i.label.replace(/(Mine|Cloud): .*\d.*/, '$1: <date>')).join(', ')}`;
    });
    // In no fixed order here: all were found at the same time.
    expect(table.sort()).toEqual([
      'Pick a venue | Launch Plan › Done · Changed here and in the cloud | Mine: <date>, Cloud: <date>',
      'Now | Website Relaunch · Changed here and in the cloud | Mine: Now, Cloud: In progress',
      'Writing | Website Relaunch · Changed here and in the cloud | Mine: Writing, Cloud: Content',
      'Website Relaunch | Boards · Changed here and in the cloud | Mine: Website Relaunch, Cloud: Website Redesign',
      'Household | Lists · Changed here and in the cloud | Mine: Household, Cloud: Home & Garden',
      'Pay rent | Reminders · Changed here and in the cloud | Mine: <date>, Cloud: <date>',
      'Order team hoodies | Launch Plan › To do · Deleted in the cloud | Restore with My Edits, !Accept Deletion, Copy Text',
      'Set up analytics | Launch Plan › In progress · Archived in the cloud | Unarchive and Apply, !Keep Archived',
      'Comment on “Draft the announcement” | Launch Plan › To do · Deleted in the cloud | Post as New Comment, !Discard, Copy Text',
      'Someday | Website Relaunch · Deleted in the cloud | Recreate Column, !Accept Deletion',
      'Fix | Website Relaunch · Deleted in the cloud | Recreate Tag, !Accept Deletion',
      'Call the dentist about the filling | Reminders · Deleted in the cloud | Restore with My Edits, !Accept Deletion',
      'Book a photographer | Launch Plan › To do · Deleted here, changed in the cloud | !Delete Anyway, Keep Cloud Version',
      'Submit expenses with receipts | Work · Deleted here, changed in the cloud | !Delete Anyway, Keep Cloud Version',
      'Plan the Q1 roadmap | Launch Plan › In progress · Moved here and in the cloud | Move to In progress, Keep in Done',
      'Pears | Reminders · Moved here and in the cloud | Move to Reminders, Keep in Household',
      'Old designs | Website Relaunch · Deleted here, changed in the cloud | !Delete Anyway, Keep Column',
      'Summer Party | Boards · Deleted here, changed in the cloud | !Delete Anyway, Keep Board',
      'Old Projects | Lists · Deleted here, changed in the cloud | !Delete Anyway, Keep List',
      'Review the pricing page | Launch Plan › Ideas · Its column was deleted in the cloud | Recreate Column, !Discard, Copy Text',
      'Comment on “Write the FAQ” | Website Relaunch › Backlog · Its card was deleted in the cloud | !Discard, Copy Text',
      'Team Offsite | Boards · Deleted in the cloud | Keep on This Device, !Discard, Copy All Text',
      'Book Club | Lists · Deleted in the cloud | Keep on This Device, Recreate List, !Discard, Copy All Text',
      'Family Chores | Lists · Became read-only | Keep on This Device, !Discard, Copy All Text',
    ].sort());
  });

  // Other kinds have no cause.
  const cases = CONFLICT_KINDS.flatMap(kind => [undefined, ...kind === 'readOnly' || kind === 'containerDeleteChanged' ? CONFLICT_REASONS : []]
    .map(reason => ({ kind, reason })));
  test.each(cases)('for $kind of every kind of item, cause $reason', async ({ kind, reason }) => {
    // Every option any of them has, so that none can turn from red to plain or the other way round.
    const options = ['device', 'recreate', 'restore', 'post', 'accept', 'delete', 'keep', 'discard', 'retry', 'cancel', 'mine', 'cloud', 'unarchive', 'keepArchived']
      .map(id => ({ id, label: 'Do ' + id }));
    const all = CONFLICT_OBJECTS.map((type, i) => base('k' + i, {
      kind, object: { type, key: 'k' + i, title: '', where: 'Work' }, detail: { reason, affected: ['New', ''], texts: ['One', 'Two'] },
      ...(kind === 'fields' ? { fields: url('https://a.example', 'https://b.example') } : { options }),
    }));
    await show(fakeCenter(all));
    for (const conflict of all) {
      const row = androidRow(conflict.id);
      expect(row).toEqual(await iosConflict(conflict));
      expect(row.lines[0]).toBe('Untitled');
      expect(row.header).toMatch(/ The cloud added New and Untitled\.$/);
      expect(JSON.stringify(row)).not.toMatch(/undefined|iPhone/);
      expect(row.items.filter(i => i.red).map(i => i.label)).toEqual(
        kind === 'fields' ? [] : ['Do accept', 'Do delete', 'Do discard', 'Do keepArchived']);
    }
  });

  test.each(['delete', 'move'] as const)('for a list kept as it also holds events (%s)', async (holdsOther) => {
    const conflict = base('a', {
      owner: { kind: 'collections' }, kind: 'readOnly', object: { type: 'list', key: 'u', title: 'Work', where: 'Lists' },
      options: [{ id: 'retry', label: 'Keep List' }], detail: { reason: 'refused', holdsOther },
    });
    await show(fakeCenter([conflict]));
    const row = androidRow('a');
    expect(row).toEqual(await iosConflict(conflict));
    expect(row.header).toContain('events or journal entries');
    expect(row.items).toMatchObject([{ label: 'Keep List', red: false }]);
  });

  test('for a board that couldn’t be checked before its move', async () => {
    const conflict = base('a', {
      owner: { kind: 'boards' }, kind: 'readOnly', object: { type: 'board', key: 'u', title: 'Plans', where: 'Boards' },
      options: [{ id: 'retry', label: 'Try Again' }, { id: 'discard', label: 'Discard My Change' }], detail: { reason: 'relocating', unchecked: 'move' },
    });
    await show(fakeCenter([conflict]));
    const row = androidRow('a');
    expect(row).toEqual(await iosConflict(conflict));
    expect(row.header).toBe('Forgor couldn’t check what else is on this board, so it wasn’t moved.');
  });

  test('for a board whose move would delete more than was said', async () => {
    const conflict = base('a', {
      owner: { kind: 'boards' }, kind: 'containerDeleteChanged', object: { type: 'board', key: 'u', title: 'Plans', where: 'Boards' },
      options: [{ id: 'delete', label: 'Delete Anyway' }, { id: 'keep', label: 'Keep It on Nextcloud' }], detail: { reason: 'relocating', losses: ['archived:1', 'archived:2'] },
    });
    await show(fakeCenter([conflict]));
    const row = androidRow('a');
    expect(row).toEqual(await iosConflict(conflict));
    expect(row.header).toContain('2 archived cards with any comments and assigned people would be deleted');
    expect(row.items).toMatchObject([{ label: 'Delete Anyway', red: true }, { label: 'Keep It on Nextcloud', red: false }]);
  });

  test('for the choice made and the reason it failed', async () => {
    const conflict = deleted('a');
    await show(fakeCenter([conflict], () => { throw new ResolutionRefused('This list is read-only.'); }));
    await choose('a', 'keep');
    await screen.press('conflict-done');
    const row = androidRow('a');
    expect(row).toEqual(await iosConflict(conflict, { draft: { choice: 'keep' }, error: 'Couldn’t apply this: This list is read-only.' }));
    expect(row.lines).toHaveLength(3);
    expect(row.items.map(i => i.chosen)).toEqual([false, true]);
    expect(isOpen()).toBe(true);
    expect(canApply()).toBe(true);
  });

  test('for storage issues: a failed save has nothing to choose, the others Discard', async () => {
    const issues: StorageIssue[] = [
      { kind: 'saving', count: 2, message: 'Couldn’t save 2 changes on this device. Retrying…' },
      { kind: 'unreadable', count: 1, message: '1 saved item couldn’t be read on this device.' },
      { kind: 'reset', count: 1, message: 'The demo server couldn’t be restored and was reset.' },
    ];
    await show(fakeCenter([]), { storageIssues: () => issues, subscribeStorage: () => () => {}, discardUnreadable: async () => {} });
    expect(rows()).toEqual(['storage-issue-saving', 'storage-issue-unreadable', 'storage-issue-reset']);
    expect(screen.has('storage-option-saving')).toBe(false);
    expect(screen.texts('storage-issue-saving')).toEqual((await iosRow(<IosStorageRow issue={issues[0]} discard={false} />)).lines);
    for (const issue of issues.slice(1)) {
      const ios = await iosRow(<IosStorageRow issue={issue} discard={false} onDiscard={() => {}} />);
      expect(androidRow(issue.kind, 'storage')).toEqual(ios);
      expect(ios.items).toMatchObject([{ label: 'Discard', red: true }]);
    }
  });

  test('in iOS\'s order: conflicts by kind, refused changes, gone in the cloud, read-only, the device\'s own', async () => {
    const discard = [{ id: 'discard', label: 'Discard' }];
    const issue: StorageIssue = { kind: 'saving', count: 1, message: 'Couldn’t save.' };
    const issues = [issue];
    await show(fakeCenter([
      base('b', { kind: 'readOnly', options: discard, object: { type: 'list', key: 'b', title: 'B', where: '' }, detail: { reason: 'becameReadOnly' } }),
      base('g', { kind: 'containerGone', options: discard }), base('r', { kind: 'readOnly', options: discard, detail: { reason: 'refused' } }),
      deleted('d'), base('m', { kind: 'moveClash', options: KEEP }), base('f', { fields: url('a', 'b') }),
    ]), { storageIssues: () => issues, subscribeStorage: () => () => {}, discardUnreadable: async () => {} });
    expect(rows()).toEqual([...['f', 'd', 'm', 'r', 'g', 'b'].map(id => 'conflict-section-' + id), 'storage-issue-saving']);
    const sections = screen.testIDs().filter(id => id.startsWith('sync-issues-'));
    expect(sections).toEqual(['conflicts', 'refused', 'gone', 'read-only', 'storage'].map(id => 'sync-issues-' + id));
    const within = (section: string) => screen.get('sync-issues-' + section).queryAll(i => i === screen.get('conflict-section-r') || i === screen.get('storage-issue-saving')).length;
    expect(['conflicts', 'refused', 'storage'].map(within)).toEqual([0, 1, 1]);
  });

  test('from files with the same exports', () => {
    for (const file of ['ConflictRow', 'StorageIssueRow', 'SyncIssuesSheet']) {
      const names = (extension: string) => Object.keys(jest.requireActual(`../${file}.${extension}`));
      expect(names('android.tsx')).toEqual(names('tsx'));
    }
  });
});

describe('answering', () => {
  test('choosing applies nothing; Done does, once, and closes the sheet when nothing is left', async () => {
    const center = fakeCenter([deleted('a')]);
    const onClose = await show(center);
    expect(canApply()).toBe(false);
    expect(screen.texts('conflict-option-a')).toEqual(['Choose']);
    await choose('a', 'delete');
    expect(center.resolve).not.toHaveBeenCalled();
    expect(screen.texts('conflict-option-a')).toEqual(['Delete Anyway']);
    await screen.press('conflict-done');
    expect(center.resolve.mock.calls).toEqual([['a', { kind: 'option', option: 'delete' }]]);
    expect(onClose).toHaveBeenCalled();
    expect(isOpen()).toBe(false);
  });

  test('two taps on an option, on two options and on Done resolve once, with the option tapped last', async () => {
    let finish = () => {};
    const center = fakeCenter([deleted('a')], () => new Promise<void>(resolve => { finish = resolve; }));
    await show(center);
    await open('a');
    const tap = (id: string) => screen.get(id).props.onItemPressed ?? screen.get(id).props.onButtonPressed;
    const [remove, keep] = ['delete', 'keep'].map(option => tap('conflict-option-a-' + option));
    await act(async () => { remove({}); remove({}); keep({}); });
    const done = tap('conflict-done');
    await act(async () => { done({}); done({}); });
    expect(center.resolve.mock.calls).toEqual([['a', { kind: 'option', option: 'keep' }]]);
    await act(async () => finish());
    expect(center.resolve).toHaveBeenCalledTimes(1);
  });

  test('another option tapped just before Done, before the row is drawn again, is the one that counts', async () => {
    const center = fakeCenter([deleted('a')]);
    await show(center);
    await choose('a', 'delete');
    await open('a');
    const keep = screen.get('conflict-option-a-keep').props;
    const done = screen.get('conflict-done').props;
    await act(async () => { (keep.onItemPressed ?? keep.onButtonPressed)({}); done.onButtonPressed({}); });
    expect(center.resolve.mock.calls).toEqual([['a', { kind: 'option', option: 'keep' }]]);
  });

  test('an answer to a conflict that a sync changes is forgotten, also with its menu open or an old tap under way', async () => {
    const center = fakeCenter([base('a', { fields: url('mine', 'cloud') })]);
    await show(center);
    await choose('a', 'cloud');
    await open('a');
    const old = screen.get('conflict-option-a-cloud').props;
    const done = screen.get('conflict-done').props;
    await act(async () => {
      center.set(() => [base('a', { fields: url('mine', 'newer') })]);
      (old.onItemPressed ?? old.onButtonPressed)({});
      done.onButtonPressed({});
    });
    expect(center.resolve).not.toHaveBeenCalled();
    expect(canApply()).toBe(false);
    expect(screen.texts('conflict-section-a').at(-1)).toBe('This changed meanwhile. Choose again.');
    expect(screen.texts('conflict-option-a')).toEqual(['Choose']);
    expect(screen.all('DropdownMenuView').some(menu => menu.props.expanded)).toBe(false);
    expect(androidRow('a').items[1].label).toBe('Cloud: newer');
  });

  test('a conflict that changes or goes while Done applies another one is not answered', async () => {
    const center = fakeCenter([deleted('a'), base('b', { fields: url('mine', 'cloud') }), deleted('c')], id => {
      if (id === 'b') return;
      center.set(all => all.filter(c => c.id !== 'c').map(c => c.id === 'b' ? base('b', { fields: url('mine', 'newer') }) : c));
    });
    await show(center);
    for (const [id, option] of [['b', 'cloud'], ['a', 'keep'], ['c', 'delete']]) await choose(id, option);
    // `b` is first in the sheet's order, but Done goes by the center's.
    await screen.press('conflict-done');
    expect(center.resolve.mock.calls.map(([id]) => id)).toEqual(['a']);
    expect(rows()).toEqual(['conflict-section-b']);
    expect(screen.texts('conflict-option-b')).toEqual(['Choose']);
    expect(isOpen()).toBe(true);
  });

  test.each(MOVING_ON)('nothing is chosen for %s; a sync that changes nothing keeps the choice', async (_name, start) => {
    const { h, option, conflict, moveOn } = await start();
    const { reopen } = await show(h.center);
    const { id } = conflict();
    await choose(id, option);
    await act(async () => void await h.pass());
    expect(canApply()).toBe(true);
    await screen.press('conflict-later');
    await reopen();
    expect(canApply()).toBe(true);
    await screen.press('conflict-later');
    await act(moveOn);
    await reopen();
    expect(screen.texts('conflict-option-' + id)).toEqual(['Choose']);
    expect(canApply()).toBe(false);
  });

  const CHANGED = 'This changed meanwhile. Choose again.';
  test('an answer that Done leaves out says so under its row, until there is another one', async () => {
    const newer = base('b', { fields: url('mine', 'newer') });
    const center = fakeCenter([deleted('a'), base('b', { fields: url('mine', 'cloud') }), deleted('c'), deleted('d')], id => {
      if (id === 'a') center.set(all => all.filter(c => c.id !== 'c').map(c => c.id === 'b' ? newer : c));
    });
    const { reopen } = await show(center);
    for (const [id, option] of [['a', 'keep'], ['b', 'cloud'], ['c', 'delete']]) await choose(id, option);
    await screen.press('conflict-done');
    expect(center.resolve.mock.calls.map(([id]) => id)).toEqual(['a']);
    expect(rows()).toEqual(['conflict-section-b', 'conflict-section-d']);
    const lines = () => screen.texts('conflict-section-b').slice(2);
    expect(lines()).toEqual([CHANGED]);
    expect(screen.texts('conflict-section-d')).toHaveLength(2);
    // It stays while the row waits, also when Done applies another one.
    await screen.press('conflict-later');
    await reopen();
    await choose('d', 'keep');
    await screen.press('conflict-done');
    expect(lines()).toEqual([CHANGED]);
    await choose('b', 'cloud');
    expect(lines()).toEqual([]);
    await screen.press('conflict-done');
    expect(center.resolve).toHaveBeenLastCalledWith('b', { kind: 'fields', choices: { url: 'cloud' } });
  });

  test('why an answer failed goes when the conflict changes', async () => {
    const center = fakeCenter([deleted('a')], () => { throw new ResolutionRefused('This list is read-only.'); });
    await show(center);
    await choose('a', 'keep');
    await screen.press('conflict-done');
    expect(screen.texts('conflict-section-a')).toHaveLength(3);
    await act(async () => center.set(() => [deleted('a', { detail: { affected: ['New'], keys: ['n'] } })]));
    expect(screen.texts('conflict-section-a')).toHaveLength(2);
  });

  test('Copy Text copies and answers nothing', async () => {
    const center = fakeCenter([deleted('a', { detail: { texts: ['First\nline', 'Second'] } })]);
    await show(center);
    await open('a');
    expect(screen.texts('conflict-copy-a')).toEqual(['Copy All Text']);
    await screen.press('conflict-copy-a');
    expect(copyText).toHaveBeenCalledWith('First\nline\n\nSecond');
    expect(canApply()).toBe(false);
    expect(screen.texts('conflict-option-a')).toEqual(['Choose']);
  });

  test('Later, Back and swiping down close it and keep the choices; Done does nothing while it closes', async () => {
    for (const leave of [() => screen.press('conflict-later'), () => screen.back(), () => screen.leaveSheet('swipe')]) {
      const center = fakeCenter([deleted('a')]);
      const onClose = await show(center);
      await choose('a', 'delete');
      const done = screen.get('conflict-done').props;
      await leave();
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(isOpen()).toBe(false);
      await act(async () => done.onButtonPressed({}));
      expect(center.resolve).not.toHaveBeenCalled();
    }
  });

  test('while it applies, nothing can be tapped and swiping or Back doesn\'t close it', async () => {
    let finish = () => {};
    const center = fakeCenter([deleted('a'), deleted('b')], () => new Promise<void>(resolve => { finish = resolve; }));
    const onClose = await show(center);
    await choose('a', 'keep');
    await screen.press('conflict-done');
    expect([canApply(), screen.isEnabled('conflict-option-b')]).toEqual([false, false]);
    await screen.back();
    await screen.leaveSheet('swipe');
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => finish());
    expect(rows()).toEqual(['conflict-section-b']);
    expect(screen.isEnabled('conflict-option-b')).toBe(true);
  });

  test('Discard deletes what could not be read', async () => {
    const inner = new MemorySyncStore();
    await inner.batch([{ key: 'tasks/t', value: { data: { id: 't', listId: 'gone', task: { uid: 'u', title: 'Private' } } } }]);
    const { store } = flakyStore(inner);
    await store.hydrate();
    const onClose = await show(fakeCenter([]), store);
    expect(screen.texts()).toContain('1 saved item couldn\'t be read on this device.');
    await screen.press('storage-option-unreadable');
    await screen.press('storage-option-unreadable-discard');
    expect(await inner.get('tasks/t')).toBeDefined();
    await screen.press('conflict-done');
    expect(await inner.get('tasks/t')).toBeUndefined();
    expect(onClose).toHaveBeenCalled();
  });
});

describe('reading and hearing it', () => {
  test('nothing in a row is cut short, however long', async () => {
    const long = 'A long title that goes on '.repeat(20).trim();
    await show(fakeCenter([deleted('a', { object: { type: 'task', key: 'a', title: long, where: long } })]));
    const texts = screen.get('conflict-section-a').queryAll(i => i.type === 'TextView');
    expect(texts.map(t => t.props.maxLines)).toEqual([undefined, undefined]);
    expect(texts[0].props.text).toBe(long);
  });

  test('TalkBack hears the item with the button and every option, the choice, and what still needs one', async () => {
    await show(fakeCenter([deleted('a', { detail: { texts: ['x'] } })]));
    expect(screen.spoken('conflict-option-a')).toBe('Choose for Task a');
    expect(['conflict-option-a-delete', 'conflict-option-a-keep', 'conflict-copy-a'].map(screen.spoken))
      .toEqual(['Delete Anyway for Task a', 'Keep Cloud Version for Task a', 'Copy Text for Task a']);
    const status = () => screen.all('IconView').map(i => i.props.contentDescription).filter(Boolean);
    expect(status()).toEqual(['Needs a choice']);
    await choose('a', 'keep');
    expect(status()).toEqual(['Chosen']);
    expect(screen.modifier('conflict-option-a', 'spoken')?.state).toBe('Keep Cloud Version');
  });
});

describe('when it opens', () => {
  function Prompted({ center }: { center: ReturnType<typeof fakeCenter> }) {
    const { shown, open: reopen, close } = useConflictPrompt(center);
    mockReopen = reopen;
    return <SyncIssuesSheet center={center} isPresented={shown} onClose={close} />;
  }
  let mockReopen = () => {};

  test('by itself once nothing is being edited; Later closes it until another issue comes', async () => {
    const center = fakeCenter([]);
    root = createRoot();
    screen = androidTree(root);
    const mounted = root;
    cleanUp.push(() => act(async () => mounted.unmount()));
    await act(async () => root.render(<Prompted center={center} />));
    let leave = () => {};
    await act(async () => { leave = editingActivity.enter(); });
    await act(async () => center.set(() => [deleted('a')]));
    expect(isOpen()).toBe(false);
    await act(async () => leave());
    expect(isOpen()).toBe(true);
    // The sheet itself is no editor: it would wait for itself.
    expect(editingActivity.getSnapshot()).toBe(0);
    await choose('a', 'keep');
    await screen.press('conflict-later');
    expect(isOpen()).toBe(false);
    await act(async () => center.set(all => [...all]));
    expect(isOpen()).toBe(false);
    await act(async () => mockReopen());
    expect(screen.texts('conflict-option-a')).toEqual(['Keep Cloud Version']);
    await screen.press('conflict-later');
    await act(async () => center.set(all => [...all, deleted('b')]));
    expect(rows()).toEqual(['conflict-section-a', 'conflict-section-b']);
  });
});
