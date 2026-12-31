import { act } from 'react';
import { createRoot } from 'test-renderer';

import { ConflictCenter, conflictId, ResolutionRefused, type Conflict, type Resolution } from '../../../data/sync/conflicts';
import type { StorageIssues } from '../../../data/store/localStore';
import { MemorySyncStore } from '../../../data/sync/store';
import { flakyStore } from '../../../data/store/__tests__/fixtures';
import { copyText } from '../../../platform/clipboard';
import { SyncIssuesSheet } from '../SyncIssuesSheet';
import { MOVING_ON } from './helpers/movingOn';

/** Spec "Conflict editor" / Sync Issues: one row per issue with a menu; Done applies what has its choice. */

jest.mock('@expo/ui/swift-ui', () => {
  const React = jest.requireActual('react');
  const wrapper = ({ children }: any) => children;
  return new Proxy({
    BottomSheet: (props: any) => React.createElement('Sheet', props),
    ConfirmationDialog: Object.assign((props: any) => React.createElement('Dialog', props),
      { Trigger: wrapper, Actions: wrapper, Message: wrapper }),
    Section: ({ header, children, ...props }: any) => React.createElement('Section', props, header, children),
    useNativeState: (value: string) => React.useRef({ value, set(next: string) { this.value = next; } }).current,
  }, { get: (obj, key: string) => Reflect.get(obj, key) ?? key });
});
jest.mock('@expo/ui/swift-ui/modifiers', () => new Proxy({}, {
  get: (_, name: string) => (...args: unknown[]) => ({ name, args }),
}));
jest.mock('react-native', () => ({ PlatformColor: String }));
jest.mock('../../../platform/clipboard', () => ({ copyText: jest.fn(async () => true) }));

type Node = { type: unknown; props: Record<string, any> };
let view: ReturnType<typeof createRoot>;
const byId = (id: string) => view.container.queryAll((i: Node) => i.props.testID === id)[0]?.props;
const sheet = () => view.container.queryAll((i: Node) => i.type === 'Sheet')[0]?.props;
const texts = () => view.container.queryAll((i: Node) => i.type === 'Text').map((t: Node) => t.props.children);

const AT = '2026-12-24T10:00:00.000Z';
const base = (id: string, extra: Partial<Conflict>): Conflict => ({
  id, owner: { kind: 'list', id: 'w' }, kind: 'fields',
  object: { type: 'task', key: id, title: 'Task ' + id, where: 'Work' }, detectedAt: AT, ...extra,
});

/** A center that keeps the given conflicts; a resolve removes one (or fails, for ids in `failing`). */
function fakeCenter(initial: Conflict[], failing: string[] = [], failure: () => Error = () => new Error('nope')) {
  const listeners = new Set<() => void>();
  let snapshot = { conflicts: initial as readonly Conflict[], loaded: true };
  const resolve = jest.fn(async (id: string, _resolution: Resolution) => {
    if (failing.includes(id)) throw failure();
    snapshot = { ...snapshot, conflicts: snapshot.conflicts.filter((c) => c.id !== id) };
    for (const l of [...listeners]) l();
  });
  return {
    subscribe: (l: () => void) => (listeners.add(l), () => void listeners.delete(l)),
    getSnapshot: () => snapshot,
    resolve,
    /** What a sync does to the conflicts. */
    set(change: (all: readonly Conflict[]) => readonly Conflict[]) {
      snapshot = { ...snapshot, conflicts: change(snapshot.conflicts) };
      for (const l of [...listeners]) l();
    },
  };
}

type Storage = StorageIssues;

async function render(center: ReturnType<typeof fakeCenter> | ConflictCenter, onClose = jest.fn(), storage?: Storage) {
  view = createRoot();
  await act(async () => view.render(<SyncIssuesSheet center={center} storage={storage} isPresented onClose={onClose} />));
  return onClose;
}
const press = (id: string) => act(async () => byId(id).onPress());
/** Picks a menu item: `conflict-option-<id>-<choice>`. */
const choose = (id: string, choice: string) => press(`conflict-option-${id}-${choice}`);
const nodeOf = (id: string) => view.container.queryAll((i: Node) => i.props.testID === id)[0] as
  (Node & { queryAll: typeof view.container.queryAll }) | undefined;
/** The strings in an element tree that the mock doesn't render (a menu's label). */
const strings = (node: unknown): string[] => {
  if (typeof node === 'string') return [node];
  if (Array.isArray(node)) return node.flatMap(strings);
  const children = (node as { props?: { children?: unknown } } | null)?.props?.children;
  return children === undefined ? [] : strings(children);
};
const menuLabel = (id: string) => strings(byId(`conflict-option-${id}`)?.label);
/** The menu's header line: the title of its first group. */
const menuHeader = (id: string) => nodeOf(`conflict-option-${id}`)?.queryAll((i: Node) => i.type === 'Section')[0]?.props.title;
/** The menu's items, in order: [testID, label]. */
const items = (id: string, prefix = 'conflict') => nodeOf(`${prefix}-option-${id}`)!.queryAll((i: Node) => i.type === 'Button')
  .map((b: Node) => [b.props.testID, b.props.label]);
const statusIcons = () => view.container.queryAll((i: Node) => i.type === 'Image' && i.props.systemName !== 'chevron.up.chevron.down')
  .map((i: Node) => [i.props.systemName, i.props.color]);
const doneDisabled = () => byId('conflict-done').modifiers.some((m: { name: string; args: unknown[] }) => m.name === 'disabled' && m.args[0] === true);

afterEach(async () => {
  await act(async () => view.unmount());
  jest.clearAllMocks();
});

const RESTORE = [{ id: 'restore', label: 'Restore with My Edits' }, { id: 'accept', label: 'Accept Deletion' }];
const KEEP = [{ id: 'delete', label: 'Delete Anyway' }, { id: 'keep', label: 'Keep Cloud Version' }];
const scalar = (field: string, label: string, mine: unknown, cloud: unknown) =>
  ({ field, label, type: 'scalar' as const, base: undefined, mine, cloud });

/** The sheet's sections (outside the rows' menus), in order: [testID, title, the row ids in it]. They are untitled. */
function sections() {
  const inMenus: unknown[] = view.container.queryAll((i: Node) => i.type === 'Menu')
    .flatMap((m: Node & { queryAll: typeof view.container.queryAll }) => m.queryAll((i: Node) => i.type === 'Section'));
  return view.container.queryAll((i: Node) => i.type === 'Section' && !inMenus.includes(i))
    .map((section: Node & { queryAll: typeof view.container.queryAll }) => [
      section.props.testID, section.props.title,
      section.queryAll((i: Node) => /^(conflict-section-|storage-issue-)/.test(String(i.props.testID))).map((i: Node) => i.props.testID),
    ]);
}

test('every kind is one row with a menu: conflicts, then refused changes, containers gone in the cloud and read-only ones', async () => {
  const center = fakeCenter([
    base('d', { kind: 'deletedEdited', options: KEEP }),
    base('f1', { fields: [scalar('url', 'URL', 'a', 'b')] }),
    base('e', { kind: 'editedDeleted', options: RESTORE }),
    base('r', { kind: 'readOnly', options: [{ id: 'discard', label: 'Discard' }], detail: { reason: 'refused' } }),
    base('g', { kind: 'containerGone', options: [{ id: 'discard', label: 'Discard' }] }),
    base('b', { kind: 'readOnly', object: { type: 'list', key: 'b', title: 'Shared', where: 'Lists' },
      options: [{ id: 'discard', label: 'Discard' }], detail: { reason: 'becameReadOnly' } }),
    base('m', { kind: 'moveClash', options: [{ id: 'mine', label: 'Move to Home' }, { id: 'cloud', label: 'Keep in Work' }] }),
    base('c', { kind: 'containerDeleteChanged', options: [{ id: 'delete', label: 'Delete Anyway' }, { id: 'keep', label: 'Keep List' }] }),
    base('f2', { fields: [scalar('url', 'URL', 'a', 'b')] }),
  ]);
  await render(center);
  expect(sheet().isPresented).toBe(true);
  expect(sections()).toEqual([
    ['sync-issues-conflicts', undefined, ['f1', 'f2', 'e', 'd', 'm', 'c'].map((id) => 'conflict-section-' + id)],
    ['sync-issues-refused', undefined, ['conflict-section-r']],
    ['sync-issues-gone', undefined, ['conflict-section-g']],
    ['sync-issues-read-only', undefined, ['conflict-section-b']],
  ]);
  for (const id of ['f1', 'f2', 'e', 'd', 'm', 'g', 'c', 'r', 'b']) {
    expect(nodeOf(`conflict-option-${id}`)?.type).toBe('Menu');
    expect(menuLabel(id)).toContain('Choose');
    expect(JSON.stringify(byId(`conflict-option-${id}`).modifiers)).toContain('borderless');
  }
  expect(view.container.queryAll((i: Node) => i.type === 'Picker')).toEqual([]);
  expect(texts()).toEqual(expect.arrayContaining(['Task e', 'Work · Deleted in the cloud']));
});

test('the sections keep their grouping but have no group headers', async () => {
  const inner = new MemorySyncStore();
  await inner.batch([{ key: 'tasks/t', value: { data: { id: 't', listId: 'gone', task: { uid: 'u', title: 'Private' } } } }]);
  const { store } = flakyStore(inner);
  await store.hydrate();
  await render(fakeCenter([
    base('f', { fields: [scalar('url', 'URL', 'a', 'b')] }),
    base('r', { kind: 'readOnly', options: [{ id: 'discard', label: 'Discard' }], detail: { reason: 'refused' } }),
    base('g', { kind: 'containerGone', options: [{ id: 'discard', label: 'Discard' }] }),
    base('b', { kind: 'readOnly', object: { type: 'list', key: 'b', title: 'Shared', where: 'Lists' },
      options: [{ id: 'discard', label: 'Discard' }], detail: { reason: 'becameReadOnly' } }),
  ]), jest.fn(), store);
  const all = sections();
  expect(all.map(([id]) => id)).toEqual(['sync-issues-conflicts', 'sync-issues-refused', 'sync-issues-gone', 'sync-issues-read-only', 'sync-issues-storage']);
  expect(all.map(([, title]) => title)).toEqual([undefined, undefined, undefined, undefined, undefined]);
  for (const title of ['Conflicts', 'Not Accepted by the Server', 'Deleted in the Cloud', 'Can’t Be Sent', 'On This iPhone']) {
    expect(texts()).not.toContain(title);
  }
});

test('the sheet is titled Sync Issues, with Later and Done', async () => {
  await render(fakeCenter([base('a', { kind: 'containerGone', options: [{ id: 'discard', label: 'Discard' }] })]));
  expect(texts()).toContain('Sync Issues');
  expect(byId('conflict-later')).toBeDefined();
  expect(byId('conflict-done')).toBeDefined();
});

test('a refused change offers Try Again and Discard My Change, Keep on This iPhone first for a list', async () => {
  const center = fakeCenter([
    base('l', { owner: { kind: 'collections' }, kind: 'readOnly', object: { type: 'list', key: 'l', title: 'Work', where: 'Lists' },
      options: [{ id: 'device', label: 'Keep on This iPhone' }, { id: 'retry', label: 'Try Again' }, { id: 'discard', label: 'Discard My Change' }],
      detail: { reason: 'refused' } }),
    base('b', { owner: { kind: 'boards' }, kind: 'readOnly', object: { type: 'board', key: 'b', title: 'Plans', where: 'Boards' },
      options: [{ id: 'retry', label: 'Try Again' }, { id: 'discard', label: 'Discard My Change' }], detail: { reason: 'refused' } }),
  ]);
  await render(center);
  expect(sections()).toEqual([['sync-issues-refused', undefined, ['conflict-section-l', 'conflict-section-b']]]);
  expect(items('l').map(([, label]) => label)).toEqual(['Keep on This iPhone', 'Try Again', 'Discard My Change']);
  expect(items('b').map(([, label]) => label)).toEqual(['Try Again', 'Discard My Change']);
  expect(byId('conflict-option-l-device').role).toBeUndefined();
  expect(byId('conflict-option-l-retry').role).toBeUndefined();
  expect(byId('conflict-option-l-discard').role).toBe('destructive');
  expect(menuHeader('l')).toBe('The server didn’t accept some changes in this list.');
  await choose('l', 'retry');
  await choose('b', 'discard');
  await press('conflict-done');
  expect(center.resolve).toHaveBeenCalledWith('l', { kind: 'option', option: 'retry' });
  expect(center.resolve).toHaveBeenCalledWith('b', { kind: 'option', option: 'discard' });
});

test('an unreadable saved item shows with Discard, and Discard removes it', async () => {
  const inner = new MemorySyncStore();
  await inner.batch([{ key: 'tasks/t', value: { data: { id: 't', listId: 'gone', task: { uid: 'u', title: 'Private' } } } }]);
  const { store } = flakyStore(inner);
  await store.hydrate();
  const onClose = await render(fakeCenter([]), jest.fn(), store);
  expect(sections()).toEqual([['sync-issues-storage', undefined, ['storage-issue-unreadable']]]);
  expect(texts()).toContain('1 saved item couldn\'t be read on this iPhone.');
  expect(texts().some((t: unknown) => typeof t === 'string' && t.includes('Private'))).toBe(false);
  expect(items('unreadable', 'storage')).toEqual([['storage-option-unreadable-discard', 'Discard']]);
  expect(byId('storage-option-unreadable-discard').role).toBe('destructive');
  expect(doneDisabled()).toBe(true);
  await press('storage-option-unreadable-discard');
  expect(statusIcons()).toEqual([['checkmark', '#34C759']]);
  expect(doneDisabled()).toBe(false);
  await press('conflict-done');
  expect((inner as unknown as { rows: Map<string, string> }).rows.has('tasks/t')).toBe(false);
  expect(byId('storage-issue-unreadable')).toBeUndefined();
  expect(onClose).toHaveBeenCalled();
});

test('a demo server reset has its own copy, and Discard dismisses it', async () => {
  const inner = new MemorySyncStore();
  await inner.batch([{ key: 'tasks/t', value: { data: { id: 't', listId: 'gone', task: { uid: 'u', title: 'Private' } } } }]);
  const { store } = flakyStore(inner);
  await store.hydrate();
  const listeners = new Set<() => void>();
  let reset = true;
  const resetIssue = { kind: 'reset' as const, count: 1, message: 'The demo server couldn’t be restored and was reset.' };
  let snapshot = [...store.storageIssues(), resetIssue];
  const dismissReset = jest.fn(() => {
    reset = false;
    snapshot = [...store.storageIssues()];
    listeners.forEach((l) => l());
  });
  const storage: Storage = {
    storageIssues: () => (reset ? snapshot : store.storageIssues()),
    subscribeStorage: (l) => (listeners.add(l), () => void listeners.delete(l)),
    discardUnreadable: jest.fn(async () => undefined),
    dismissReset,
  };
  await render(fakeCenter([]), jest.fn(), storage);
  expect(sections()).toEqual([['sync-issues-storage', undefined, ['storage-issue-unreadable', 'storage-issue-reset']]]);
  const detail = (kind: string) => nodeOf(`storage-issue-${kind}`)!.queryAll((i: Node) => i.type === 'Text').map((t: Node) => t.props.children);
  expect(detail('reset')).toEqual(['The demo server couldn’t be restored and was reset.', 'Its sample lists and boards were set up again']);
  expect(detail('unreadable')).toEqual(['1 saved item couldn\'t be read on this iPhone.', 'Kept as they are until you discard them']);
  expect(nodeOf('storage-option-reset')!.queryAll((i: Node) => i.type === 'Section')[0].props.title).toBe('Discarding dismisses this note.');
  expect(items('reset', 'storage')).toEqual([['storage-option-reset-discard', 'Discard']]);
  // Choosing Discard on the reset leaves the unreadable row unchosen.
  await press('storage-option-reset-discard');
  expect(statusIcons()).toEqual([['exclamationmark.triangle', '#FF9500'], ['checkmark', '#34C759']]);
  await press('conflict-done');
  expect(dismissReset).toHaveBeenCalledTimes(1);
  expect(storage.discardUnreadable).not.toHaveBeenCalled();
  expect(byId('storage-issue-reset')).toBeUndefined();
  expect(byId('storage-issue-unreadable')).toBeDefined();
});

test('a save failure shows until saving recovers', async () => {
  let failing = true;
  const { store, queue } = flakyStore(new MemorySyncStore(), () => failing);
  const onClose = await render(fakeCenter([base('a', { kind: 'containerGone', options: [{ id: 'discard', label: 'Discard' }] })]), jest.fn(), store);
  await act(async () => {
    store.transact((tx) => tx.put('lists', 'L', { id: 'L', name: 'L', color: '#fff', order: 0, readOnly: false }));
    await new Promise((r) => setTimeout(r, 0));
  });
  expect(sections().at(-1)).toEqual(['sync-issues-storage', undefined, ['storage-issue-saving']]);
  expect(texts()).toContain('Couldn\'t save 1 change on this iPhone. Retrying…');
  // Nothing to choose: it goes by itself.
  expect(byId('storage-option-saving')).toBeUndefined();
  failing = false;
  await act(async () => {
    queue.shift()!();
    await store.persisted();
  });
  expect(byId('storage-issue-saving')).toBeUndefined();
  expect(byId('conflict-section-a')).toBeDefined();
  expect(onClose).not.toHaveBeenCalled();
});

test.each<[string, Partial<Conflict>, string]>([
  ['fields', { fields: [scalar('url', 'URL', 'a', 'b')] }, 'Changed here and in the cloud'],
  ['editedDeleted', { kind: 'editedDeleted', options: RESTORE }, 'Deleted in the cloud'],
  ['editedDeleted (archived)', { kind: 'editedDeleted', object: { type: 'card', key: '1', title: 'Task x', where: 'Work' },
    options: [{ id: 'unarchive', label: 'Unarchive and Apply' }, { id: 'keepArchived', label: 'Keep Archived' }] }, 'Archived in the cloud'],
  ['deletedEdited', { kind: 'deletedEdited', options: KEEP }, 'Deleted here, changed in the cloud'],
  ['moveClash', { kind: 'moveClash', options: [{ id: 'mine', label: 'Move to A' }, { id: 'cloud', label: 'Keep in B' }] }, 'Moved here and in the cloud'],
  ['containerGone (a container)', { kind: 'containerGone', object: { type: 'list', key: 'u', title: 'Task x', where: 'Work' },
    options: [{ id: 'discard', label: 'Discard' }] }, 'Deleted in the cloud'],
  ['containerGone (a card)', { kind: 'containerGone', object: { type: 'card', key: '1', title: 'Task x', where: 'Work' },
    options: [{ id: 'discard', label: 'Discard' }] }, 'Its column was deleted in the cloud'],
  ['containerDeleteChanged', { kind: 'containerDeleteChanged', options: KEEP }, 'Deleted here, changed in the cloud'],
  ['readOnly (became read-only)', { kind: 'readOnly', object: { type: 'list', key: 'u', title: 'Task x', where: 'Work' },
    options: [{ id: 'discard', label: 'Discard' }], detail: { reason: 'becameReadOnly' } }, 'Became read-only'],
])('%s: the subtitle says where and what happened, short', async (_name, extra, what) => {
  await render(fakeCenter([base('x', extra)]));
  expect(texts()).toContain('Work · ' + what);
});

test('the status icon is an orange warning until a choice, then a green check', async () => {
  await render(fakeCenter([base('e', { kind: 'editedDeleted', options: RESTORE })]));
  expect(statusIcons()).toEqual([['exclamationmark.triangle', '#FF9500']]);
  await choose('e', 'restore');
  expect(statusIcons()).toEqual([['checkmark', '#34C759']]);
});

test('the menu: a header line, the options (destructive ones red, a check on the chosen one)', async () => {
  const center = fakeCenter([base('d', {
    kind: 'deletedEdited', options: KEEP, detail: { affected: ['Book hotel', ''], keys: ['x', 'y'] },
  })]);
  await render(center);
  expect(menuHeader('d')).toBe('You deleted this reminder here, but it was changed in the cloud. The cloud added Book hotel and Untitled.');
  expect(items('d')).toEqual([['conflict-option-d-delete', 'Delete Anyway'], ['conflict-option-d-keep', 'Keep Cloud Version']]);
  expect(byId('conflict-option-d-delete').role).toBe('destructive');
  expect(byId('conflict-option-d-keep').role).toBeUndefined();
  expect(byId('conflict-option-d-keep').systemImage).toBeUndefined();
  expect(doneDisabled()).toBe(true);
  await choose('d', 'keep');
  expect(byId('conflict-option-d-keep').systemImage).toBe('checkmark');
  expect(byId('conflict-option-d-delete').systemImage).toBeUndefined();
  expect(menuLabel('d')).toContain('Keep Cloud Version');
  expect(doneDisabled()).toBe(false);
  await press('conflict-done');
  expect(center.resolve).toHaveBeenCalledWith('d', { kind: 'option', option: 'keep' });
});

test.each(['accept', 'delete', 'discard', 'keepArchived'])('%s is destructive', async (option) => {
  await render(fakeCenter([base('o', { kind: 'editedDeleted', options: [{ id: 'other', label: 'Other' }, { id: option, label: 'It' }] })]));
  expect(byId(`conflict-option-o-${option}`).role).toBe('destructive');
  expect(byId('conflict-option-o-other').role).toBeUndefined();
});

test('a fields conflict: Mine and Cloud with their values; Cloud resolves every field with the cloud', async () => {
  const center = fakeCenter([base('a', {
    fields: [scalar('schedule', 'Date and Repeat', { due: '2027-03-05' }, {}), scalar('url', 'URL', 'https://mine', 'https://cloud')],
  })]);
  const onClose = await render(center);
  expect(menuHeader('a')).toBe('This reminder was changed here and in the cloud. Choose what to keep.');
  const [[mineId, mine], [cloudId, cloud]] = items('a');
  expect([mineId, cloudId]).toEqual(['conflict-option-a-mine', 'conflict-option-a-cloud']);
  expect(mine).toMatch(/^Mine: .+ · https:\/\/mine$/);
  expect(cloud).toBe('Cloud: None · https://cloud');
  expect(doneDisabled()).toBe(true);
  await choose('a', 'cloud');
  expect(menuLabel('a')).toContain('Cloud');
  expect(byId('conflict-option-a-cloud').systemImage).toBe('checkmark');
  expect(doneDisabled()).toBe(false);
  await press('conflict-done');
  expect(center.resolve).toHaveBeenCalledWith('a', { kind: 'fields', choices: { schedule: 'cloud', url: 'cloud' } });
  expect(onClose).toHaveBeenCalled(); // nothing left
});

test('a held text conflict from before copies: Mine / Cloud with a one-line preview, Mine keeps mine', async () => {
  const long = 'Buy oat milk\nat the market, and bread, and eggs, and a newspaper for Sunday';
  const center = fakeCenter([base('t', {
    fields: [{ field: 'notes', label: 'Notes', type: 'text', base: 'x', mine: long, cloud: 'Soy' }],
  })]);
  await render(center);
  const [[, mine], [, cloud]] = items('t');
  expect(mine).not.toContain('\n');
  expect(mine.startsWith('Mine: Buy oat milk at the market')).toBe(true);
  expect(mine.endsWith('…')).toBe(true);
  expect(mine.length).toBeLessThan(long.length);
  expect(cloud).toBe('Cloud: Soy');
  await choose('t', 'mine');
  expect(menuLabel('t')).toContain('Mine');
  await press('conflict-done');
  expect(center.resolve).toHaveBeenCalledWith('t', { kind: 'fields', choices: { notes: 'mine' } });
});

test('long texts that differ only at the end show the difference, with the shared start cut', async () => {
  const start = 'Pack the tent, the stove, two sleeping bags and the lantern for';
  await render(fakeCenter([base('t', {
    fields: [{ field: 'notes', label: 'Notes', type: 'text', base: '', mine: start + ' Friday', cloud: start + ' Saturday' }],
  })]));
  const [[, mine], [, cloud]] = items('t');
  expect(mine).not.toBe(cloud.replace('Cloud', 'Mine'));
  expect(mine).toMatch(/^Mine: ….*Friday$/);
  expect(cloud).toMatch(/^Cloud: ….*Saturday$/);
});

test('texts that differ only in line breaks show them', async () => {
  await render(fakeCenter([base('t', {
    fields: [{ field: 'notes', label: 'Notes', type: 'text', base: '', mine: 'Eggs\nMilk', cloud: 'Eggs Milk' }],
  })]));
  const [[, mine], [, cloud]] = items('t');
  expect(mine).toBe('Mine: Eggs↵Milk');
  expect(cloud).toBe('Cloud: Eggs Milk');
});

test('a held text conflict offers Copy All Text: mine, then the cloud, and resolves nothing', async () => {
  const center = fakeCenter([base('t', {
    fields: [
      { field: 'title', label: 'Title', type: 'text', base: 'a', mine: 'Mine title', cloud: 'Cloud title' },
      scalar('url', 'URL', 'https://mine', 'https://cloud'),
      { field: 'notes', label: 'Notes', type: 'text', base: 'a', mine: 'Mine notes', cloud: 'Cloud notes' },
    ],
  })]);
  await render(center);
  const groups = nodeOf('conflict-option-t')!.queryAll((i: Node) => i.type === 'Section');
  expect(groups[1].queryAll((i: Node) => i.type === 'Button').map((b: Node) => b.props.label)).toEqual(['Copy All Text']);
  await press('conflict-copy-t');
  expect(copyText).toHaveBeenCalledWith('Mine title\n\nMine notes\n\nCloud title\n\nCloud notes');
  expect(menuLabel('t')).toContain('Choose');
  expect(center.resolve).not.toHaveBeenCalled();
});

test('a scalar fields conflict has nothing to Copy', async () => {
  await render(fakeCenter([base('a', { fields: [scalar('url', 'URL', 'a', 'b')] })]));
  expect(byId('conflict-copy-a')).toBeUndefined();
});

test('Copy Text copies the text and never resolves anything; several texts are Copy All Text, joined by a blank line', async () => {
  const center = fakeCenter([
    base('g', {
      owner: { kind: 'collections' }, kind: 'containerGone',
      object: { type: 'list', key: 'memory://w/', title: 'Work', where: 'Lists' },
      options: [{ id: 'device', label: 'Keep on This iPhone' }, { id: 'recreate', label: 'Recreate List' }, { id: 'discard', label: 'Discard' }],
      detail: { texts: ['First', 'Second'] },
    }),
    base('c', { kind: 'containerGone', options: [{ id: 'discard', label: 'Discard' }], detail: { texts: ['Only'] } }),
  ]);
  await render(center);
  // In its own group, after the options.
  const groups = nodeOf('conflict-option-g')!.queryAll((i: Node) => i.type === 'Section');
  expect(groups).toHaveLength(2);
  expect(groups[1].queryAll((i: Node) => i.type === 'Button').map((b: Node) => b.props.testID)).toEqual(['conflict-copy-g']);
  expect(byId('conflict-copy-g').label).toBe('Copy All Text');
  expect(byId('conflict-copy-c').label).toBe('Copy Text');
  await press('conflict-copy-g');
  expect(copyText).toHaveBeenCalledWith('First\n\nSecond');
  await press('conflict-copy-c');
  expect(copyText).toHaveBeenCalledWith('Only');
  expect(menuLabel('g')).toContain('Choose');
  await press('conflict-done'); // nothing chosen: Done does nothing either
  expect(center.resolve).not.toHaveBeenCalled();
  expect(byId('conflict-section-g')).toBeDefined();
});

test('Done applies the rows that have a choice; the others stay, and the sheet stays open', async () => {
  const center = fakeCenter([
    base('a', { kind: 'deletedEdited', options: KEEP }),
    base('b', { kind: 'deletedEdited', options: KEEP }),
    base('c', { kind: 'deletedEdited', options: KEEP }),
  ], ['c']);
  const onClose = await render(center);
  await choose('a', 'keep');
  await choose('c', 'keep');
  await press('conflict-done');
  expect(center.resolve.mock.calls.map(([id]) => id)).toEqual(['a', 'c']);
  expect(byId('conflict-section-a')).toBeUndefined();
  expect(byId('conflict-section-b')).toBeDefined();
  // A failed one stays with its choice and says so.
  expect(byId('conflict-section-c')).toBeDefined();
  expect(menuLabel('c')).toContain('Keep Cloud Version');
  expect(onClose).not.toHaveBeenCalled();
  expect(sheet().isPresented).toBe(true);
});

test('a refused resolution shows its message under its row; another failure says what errorText says', async () => {
  const center = fakeCenter([base('a', { kind: 'deletedEdited', options: KEEP }), base('b', { kind: 'deletedEdited', options: KEEP })],
    ['a'], () => new ResolutionRefused('This list is read-only.'));
  await render(center);
  await choose('a', 'keep');
  await press('conflict-done');
  const row = nodeOf('conflict-section-a')!.queryAll((i: Node) => i.type === 'Text').map((t: Node) => t.props.children);
  expect(row).toEqual(['Task a', 'Work · Deleted here, changed in the cloud', 'Couldn’t apply this: This list is read-only.']);
  expect(nodeOf('conflict-section-b')!.queryAll((i: Node) => i.type === 'Text')).toHaveLength(2);
  await act(async () => view.unmount());
  const other = fakeCenter([base('b', { kind: 'deletedEdited', options: KEEP })], ['b'], () => new Error('internal detail'));
  await render(other);
  await choose('b', 'keep');
  await press('conflict-done');
  expect(texts()).toContain('Couldn’t apply this: Something went wrong.');
  expect(texts().some((t: unknown) => typeof t === 'string' && t.includes('internal detail'))).toBe(false);
});

test.each(MOVING_ON)('nothing is chosen for %s', async (_name, start) => {
  const { h, option, conflict, moveOn } = await start();
  await render(h.center);
  await choose(conflict().id, option);
  await act(async () => void await h.pass());
  expect(doneDisabled()).toBe(false);
  await press('conflict-later');
  await act(moveOn);
  expect(menuLabel(conflict().id)).toEqual(['Choose']);
  expect(doneDisabled()).toBe(true);
});

test('Later closes without resolving', async () => {
  const center = fakeCenter([base('a', { kind: 'containerGone', options: [{ id: 'discard', label: 'Discard' }] })]);
  const onClose = await render(center);
  await choose('a', 'discard');
  await press('conflict-later');
  expect(onClose).toHaveBeenCalled();
  expect(center.resolve).not.toHaveBeenCalled();
});

// Home's former refused-lists banner and gone-list Discard live here now (and the refused board create).
// A list gone, refused or read-only offers Keep on This iPhone first (docs/conflicts.md #28, #30).
test.each<[string, Partial<Conflict>, string[], RegExp, string]>([
  ['a list gone in the cloud (#28)', {
    owner: { kind: 'collections' }, kind: 'containerGone', object: { type: 'list', key: 'u', title: 'Work', where: 'Lists' },
    options: [{ id: 'device', label: 'Keep on This iPhone' }, { id: 'recreate', label: 'Recreate List' }, { id: 'discard', label: 'Discard' }],
  }, ['Keep on This iPhone', 'Recreate List', 'Discard'], /deleted in the cloud/, 'Deleted in the cloud'],
  ['a refused list create', {
    owner: { kind: 'collections' }, kind: 'readOnly', object: { type: 'list', key: 'u', title: 'Trip', where: 'Lists' },
    options: [{ id: 'device', label: 'Keep on This iPhone' }, { id: 'retry', label: 'Try Again' }, { id: 'discard', label: 'Discard' }], detail: { reason: 'createRefused' },
  }, ['Keep on This iPhone', 'Try Again', 'Discard'], /didn’t create this list/, 'Not created by the server'],
  ['a list that became read-only (#30)', {
    owner: { kind: 'collections' }, kind: 'readOnly', object: { type: 'list', key: 'u', title: 'Shared', where: 'Lists' },
    options: [{ id: 'device', label: 'Keep on This iPhone' }, { id: 'discard', label: 'Discard' }], detail: { reason: 'becameReadOnly' },
  }, ['Keep on This iPhone', 'Discard'], /became read-only/, 'Became read-only'],
  ['a list whose writes the server refused', {
    owner: { kind: 'collections' }, kind: 'readOnly', object: { type: 'list', key: 'u', title: 'Work', where: 'Lists' },
    options: [{ id: 'device', label: 'Keep on This iPhone' }, { id: 'retry', label: 'Try Again' }, { id: 'discard', label: 'Discard' }], detail: { reason: 'refused' },
  }, ['Keep on This iPhone', 'Try Again', 'Discard'], /didn’t accept some changes in this list/, 'Some changes not accepted'],
  ['a list whose saved changes can’t be read', {
    owner: { kind: 'collections' }, kind: 'readOnly', object: { type: 'list', key: 'u', title: 'Work', where: 'Lists' },
    options: [{ id: 'discard', label: 'Discard' }], detail: { reason: 'unreadable' },
  }, ['Discard'], /list’s saved changes can’t be read/, 'Saved changes can’t be read'],
  ['a list deleted here and changed in the cloud (#29)', {
    owner: { kind: 'collections' }, kind: 'containerDeleteChanged', object: { type: 'list', key: 'u', title: 'Work', where: 'Lists' },
    options: [{ id: 'delete', label: 'Delete Anyway' }, { id: 'keep', label: 'Keep List' }],
  }, ['Delete Anyway', 'Keep List'], /You deleted this list here/, 'Deleted here, changed in the cloud'],
  ['a refused board create', {
    owner: { kind: 'boards' }, kind: 'readOnly', object: { type: 'board', key: '-1', title: 'Plans', where: 'Boards' },
    options: [{ id: 'retry', label: 'Try Again' }, { id: 'discard', label: 'Discard' }], detail: { reason: 'createRefused' },
  }, ['Try Again', 'Discard'], /didn’t create this board/, 'Not created by the server'],
  ['a board created here whose saved changes can’t be read', {
    owner: { kind: 'boards' }, kind: 'readOnly', object: { type: 'board', key: '-1', title: 'Plans', where: 'Boards' },
    options: [{ id: 'discard', label: 'Discard' }], detail: { reason: 'unreadable' },
  }, ['Discard'], /board’s saved changes can’t be read/, 'Saved changes can’t be read'],
  ['a board whose update, archive or delete the server refused', {
    owner: { kind: 'boards' }, kind: 'readOnly', object: { type: 'board', key: '7', title: 'Plans', where: 'Boards' },
    options: [{ id: 'retry', label: 'Try Again' }, { id: 'discard', label: 'Discard' }], detail: { reason: 'refused' },
  }, ['Try Again', 'Discard'], /didn’t accept some changes in this board/, 'Some changes not accepted'],
  ['a list whose move to This iPhone the server refused (#55)', {
    owner: { kind: 'collections' }, kind: 'readOnly', object: { type: 'list', key: 'u', title: 'Work', where: 'Lists' },
    options: [{ id: 'device', label: 'Keep on This iPhone' }, { id: 'retry', label: 'Try Again' }, { id: 'discard', label: 'Discard My Change' }],
    detail: { reason: 'relocating' },
  }, ['Keep on This iPhone', 'Try Again', 'Discard My Change'], /didn’t accept this move/, 'Move not accepted'],
  ['a board not moved as Forgor couldn’t check it (#55)', {
    owner: { kind: 'boards' }, kind: 'readOnly', object: { type: 'board', key: 'u', title: 'Plans', where: 'Boards' },
    options: [{ id: 'retry', label: 'Try Again' }, { id: 'discard', label: 'Discard My Change' }], detail: { reason: 'relocating', unchecked: 'move' },
  }, ['Try Again', 'Discard My Change'], /^Forgor couldn’t check what else is on this board, so it wasn’t moved\.$/, 'Not moved: couldn’t be checked'],
  ['a list not deleted as Forgor couldn’t check it (#56)', {
    owner: { kind: 'collections' }, kind: 'readOnly', object: { type: 'list', key: 'u', title: 'Plans', where: 'Lists' },
    options: [{ id: 'retry', label: 'Try Again' }, { id: 'discard', label: 'Discard My Change' }], detail: { reason: 'refused', unchecked: 'delete' },
  }, ['Try Again', 'Discard My Change'], /^Forgor couldn’t check what else is in this list, so it wasn’t deleted\.$/, 'Not deleted: couldn’t be checked'],
  ['a board not archived as Forgor couldn’t check it (#47)', {
    owner: { kind: 'boards' }, kind: 'readOnly', object: { type: 'board', key: 'u', title: 'Plans', where: 'Boards' },
    options: [{ id: 'retry', label: 'Try Again' }, { id: 'discard', label: 'Discard My Change' }], detail: { reason: 'refused', unchecked: 'archive' },
  }, ['Try Again', 'Discard My Change'], /couldn’t check what else is on this board, so it wasn’t archived\.$/, 'Not archived: couldn’t be checked'],
  ['a list not deleted as it also holds events (#56)', {
    owner: { kind: 'collections' }, kind: 'readOnly', object: { type: 'list', key: 'u', title: 'Work', where: 'Lists' },
    options: [{ id: 'retry', label: 'Keep List' }], detail: { reason: 'refused', holdsOther: 'delete' },
  }, ['Keep List'], /^This list also holds events or journal entries\. Deleting it would delete them too, so it stays where it is\.$/, 'Not deleted: it also holds events'],
  ['a list not moved to This iPhone as it also holds events (#56)', {
    owner: { kind: 'collections' }, kind: 'readOnly', object: { type: 'list', key: 'u', title: 'Work', where: 'Lists' },
    options: [{ id: 'retry', label: 'Keep List' }], detail: { reason: 'refused', holdsOther: 'move' },
  }, ['Keep List'], /Moving it would delete them too/, 'Not moved: it also holds events'],
  ['a board whose move to This iPhone would delete more (#55)', {
    owner: { kind: 'boards' }, kind: 'containerDeleteChanged', object: { type: 'board', key: 'u', title: 'Plans', where: 'Boards' },
    options: [{ id: 'delete', label: 'Delete Anyway' }, { id: 'keep', label: 'Keep It on Nextcloud' }], detail: { reason: 'relocating', losses: ['archived:1', 'start:2'] },
  }, ['Delete Anyway', 'Keep It on Nextcloud'], /^You moved this board to This iPhone, but 1 archived card with any comments and assigned people, and the start dates would be deleted with it in the cloud\.$/, 'Moved to This iPhone, more would be deleted'],
  ['a shared board whose move to This iPhone would take it from others (#55)', {
    owner: { kind: 'boards' }, kind: 'containerDeleteChanged', object: { type: 'board', key: 'u', title: 'Plans', where: 'Boards' },
    options: [{ id: 'delete', label: 'Delete Anyway' }, { id: 'keep', label: 'Keep It on Nextcloud' }], detail: { reason: 'relocating', losses: ['share:0:alex', 'share:0:sam'] },
  }, ['Delete Anyway', 'Keep It on Nextcloud'], /^You moved this board to This iPhone, but it’s shared with 2 people, who would lose it too\.$/, 'Moved to This iPhone, others would lose it'],
  ['a shared board with more on it that also changed (#55)', {
    owner: { kind: 'boards' }, kind: 'containerDeleteChanged', object: { type: 'board', key: 'u', title: 'Plans', where: 'Boards' },
    options: [{ id: 'delete', label: 'Delete Anyway' }, { id: 'keep', label: 'Keep It on Nextcloud' }], detail: { reason: 'relocating', losses: ['share:1:design', 'attachment:1:1'], changed: true },
  }, ['Delete Anyway', 'Keep It on Nextcloud'], /but things in it were added or changed in the cloud, 1 attachment would be deleted with it in the cloud, and it’s shared with 1 group, who would lose it too\.$/, 'Moved to This iPhone, more would be deleted'],
  ['a list shared with the user, not deleted as it also holds events (#56)', {
    owner: { kind: 'collections' }, kind: 'readOnly', object: { type: 'list', key: 'u', title: 'Work', where: 'Lists' },
    options: [{ id: 'retry', label: 'Keep List' }], detail: { reason: 'refused', holdsOther: 'delete', shared: true },
  }, ['Keep List'], /^This list is shared with you and also holds events or journal entries\. Deleting it would remove them for you too, so it stays where it is\.$/, 'Not deleted: it also holds events'],
  ['a board that also changed after its pull (#55)', {
    owner: { kind: 'boards' }, kind: 'containerDeleteChanged', object: { type: 'board', key: 'u', title: 'Plans', where: 'Boards' },
    options: [{ id: 'delete', label: 'Delete Anyway' }, { id: 'keep', label: 'Keep It on Nextcloud' }], detail: { reason: 'relocating', losses: ['attachment:1:1'], changed: true },
  }, ['Delete Anyway', 'Keep It on Nextcloud'], /but things in it were added or changed in the cloud, and 1 attachment would be deleted with it in the cloud\.$/, 'Moved to This iPhone, more would be deleted'],
  ['a move the server refused', {
    owner: { kind: 'transfer', id: 't' }, kind: 'readOnly', object: { type: 'task', key: 'u', title: 'Report', where: 'Work' },
    options: [{ id: 'retry', label: 'Try Again' }, { id: 'cancel', label: 'Cancel Move' }],
  }, ['Try Again', 'Cancel Move'], /didn’t accept this move/, 'Move not accepted'],
])('%s: its named options, its copy, and resolving with each', async (_name, extra, labels, copy, what) => {
  const conflict = base('x', extra);
  const center = fakeCenter([conflict]);
  await render(center);
  expect(items('x').map(([, label]) => label)).toEqual(labels);
  expect(menuHeader('x')).toMatch(copy);
  expect(texts()).toContain(`${conflict.object.where} · ${what}`);
  const last = conflict.options!.at(-1)!.id;
  await choose('x', last);
  await press('conflict-done');
  expect(center.resolve).toHaveBeenCalledWith('x', { kind: 'option', option: last });
});

test('a list conflict row offers Keep on This iPhone first, not red', async () => {
  const center = fakeCenter([base('g', {
    owner: { kind: 'collections' }, kind: 'containerGone', object: { type: 'list', key: 'l1', title: 'Work', where: 'Lists' },
    options: [{ id: 'device', label: 'Keep on This iPhone' }, { id: 'recreate', label: 'Recreate List' }, { id: 'discard', label: 'Discard' }],
  })]);
  await render(center);
  expect(items('g')[0]).toEqual(['conflict-option-g-device', 'Keep on This iPhone']);
  expect(byId('conflict-option-g-device').role).toBeUndefined();
  expect(byId('conflict-option-g-recreate').role).toBeUndefined();
  expect(byId('conflict-option-g-discard').role).toBe('destructive');
  await choose('g', 'device');
  expect(menuLabel('g')).toContain('Keep on This iPhone');
  await press('conflict-done');
  expect(center.resolve).toHaveBeenCalledWith('g', { kind: 'option', option: 'device' });
});

test('a held text conflict stored before copies resolves with Mine', async () => {
  // A title clash held by part 3: stored with the text merge's unit and hunks, read back after a restart.
  const records = new MemorySyncStore();
  const owner = { kind: 'list', id: 'w' } as const;
  const id = conflictId(owner, 'm', 'fields');
  await records.batch([{
    key: `conflict/${id}`,
    value: {
      id, owner, kind: 'fields', detectedAt: AT,
      object: { type: 'task', key: 'm', title: 'buy oat milk', where: 'Work' },
      fields: [{
        field: 'title', label: 'Title', type: 'text', unit: 'words', base: 'buy milk', mine: 'buy oat milk', cloud: 'buy soy milk',
        hunks: [{ kind: 'ok', text: 'buy ' }, { kind: 'conflict', base: '', mine: 'oat ', cloud: 'soy ' }, { kind: 'ok', text: 'milk' }],
      }],
    },
  }]);
  const center = new ConflictCenter(records);
  await center.hydrate();
  const resolved: Resolution[] = [];
  center.register('list:w', async (_conflict, resolution) => void resolved.push(resolution));
  const onClose = await render(center);
  expect(items(id)).toEqual([
    [`conflict-option-${id}-mine`, 'Mine: buy oat milk'], [`conflict-option-${id}-cloud`, 'Cloud: buy soy milk'],
    [`conflict-copy-${id}`, 'Copy All Text'],
  ]);
  await choose(id, 'mine');
  await press('conflict-done');
  expect(resolved).toEqual([{ kind: 'fields', choices: { title: 'mine' } }]);
  expect(center.has(id)).toBe(false);
  expect(onClose).toHaveBeenCalled();
});


describe('Done looks again at what it applies', () => {
  const CHANGED = 'This changed meanwhile. Choose again.';
  const link = (cloud: string) => ({ fields: [scalar('url', 'URL', 'mine', cloud)] });
  const deleted = (id: string) => base(id, { kind: 'deletedEdited', options: KEEP });

  test('an issue that a sync changed or settled meanwhile is left out; the changed one says so until it is answered again', async () => {
    const center = fakeCenter([deleted('a'), base('b', link('cloud')), deleted('c'), deleted('d')]);
    const resolve = center.resolve.getMockImplementation()!;
    center.resolve.mockImplementation(async (id, resolution) => {
      await resolve(id, resolution);
      if (id === 'a') center.set((all) => all.filter((c) => c.id !== 'c').map((c) => (c.id === 'b' ? base('b', link('newer')) : c)));
    });
    const onClose = await render(center);
    for (const [id, option] of [['a', 'keep'], ['b', 'cloud'], ['c', 'delete']]) await choose(id, option);
    await press('conflict-done');
    expect(center.resolve.mock.calls.map(([id]) => id)).toEqual(['a']);
    expect(strings(byId('conflict-section-b').children)).toContain(CHANGED);
    expect(strings(byId('conflict-section-d').children)).not.toContain(CHANGED);
    expect(menuLabel('b')).toContain('Choose');
    expect(doneDisabled()).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    await choose('b', 'cloud');
    expect(texts()).not.toContain(CHANGED);
    await press('conflict-done');
    expect(center.resolve).toHaveBeenLastCalledWith('b', { kind: 'fields', choices: { url: 'cloud' } });
  });

  test('a change that arrives with the tap on Done, before the row is drawn again', async () => {
    const center = fakeCenter([base('a', link('cloud'))]);
    await render(center);
    await choose('a', 'cloud');
    const done = byId('conflict-done').onPress;
    await act(async () => {
      center.set(() => [base('a', link('newer'))]);
      done();
    });
    expect(center.resolve).not.toHaveBeenCalled();
    expect(texts()).toContain(CHANGED);
  });

  test('a second tap on Done sends nothing twice, and the choice tapped last counts', async () => {
    const center = fakeCenter([deleted('a')]);
    let finish = () => {};
    center.resolve.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
    await render(center);
    await choose('a', 'delete');
    const keep = byId('conflict-option-a-keep').onPress;
    const done = byId('conflict-done').onPress;
    await act(async () => { keep(); done(); done(); });
    await act(async () => finish());
    expect(center.resolve.mock.calls).toEqual([['a', { kind: 'option', option: 'keep' }]]);
  });

  test('a tap on Done while the sheet closes does nothing', async () => {
    const center = fakeCenter([deleted('a')]);
    await render(center);
    await choose('a', 'delete');
    const done = byId('conflict-done').onPress;
    await act(async () => view.render(<SyncIssuesSheet center={center} isPresented={false} onClose={jest.fn()} />));
    await act(async () => done());
    expect(center.resolve).not.toHaveBeenCalled();
  });
});
