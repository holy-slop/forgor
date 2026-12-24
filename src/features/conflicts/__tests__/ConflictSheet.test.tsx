import { act } from 'react';
import { createRoot } from 'test-renderer';

import { createTodoIcs } from '../../../model';
import { AccountStore } from '../../../data/accountStore';
import { MemoryListCollections } from '../../../data/demo/collections';
import { MemoryKeyValueStore } from '../../../data/local';
import { MemoryTodoStore } from '../../../data/memoryStore';
import { ConflictCenter, conflictId, ResolutionRefused, type Conflict, type Resolution } from '../../../data/sync/conflicts';
import { MemorySyncStore } from '../../../data/sync/store';
import { copyText } from '../../../platform/clipboard';
import { mergeText } from '../../../model/textMerge';
import { ConflictSheet } from '../ConflictSheet';

/** Spec "Conflict editor": one section per conflict; Done applies what has its choices. */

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
  id, owner: { kind: 'list', url: 'memory://w/' }, kind: 'fields',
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
  };
}

async function render(center: ReturnType<typeof fakeCenter> | ConflictCenter, onClose = jest.fn()) {
  view = createRoot();
  await act(async () => view.render(<ConflictSheet center={center} isPresented onClose={onClose} />));
  return onClose;
}
const press = (id: string) => act(async () => byId(id).onPress());
const pick = (id: string, value: string) => act(async () => byId(id).onSelectionChange(value));

afterEach(async () => {
  await act(async () => view.unmount());
  jest.clearAllMocks();
});

test('a scalar field: Mine and Cloud values, a Mine/Cloud choice, Done resolves with it', async () => {
  const center = fakeCenter([base('a', {
    fields: [{ field: 'schedule', label: 'Date and Repeat', type: 'scalar', base: {}, mine: { due: '2027-03-05' }, cloud: {} }],
  })]);
  const onClose = await render(center);
  expect(byId('conflict-section-a')).toBeDefined();
  expect(texts()).toEqual(expect.arrayContaining(['Task a', 'Work', 'Date and Repeat', 'Cloud: None']));
  expect(byId('conflict-done').modifiers).toContainEqual({ name: 'disabled', args: [true] }); // nothing chosen yet
  expect(byId('conflict-choice-a-schedule').selection).toBeNull();
  await pick('conflict-choice-a-schedule', 'cloud');
  expect(byId('conflict-choice-a-schedule').selection).toBe('cloud');
  await press('conflict-done');
  expect(center.resolve).toHaveBeenCalledWith('a', { kind: 'fields', choices: { schedule: 'cloud' } });
  expect(onClose).toHaveBeenCalled(); // nothing left
});

test('a text field: a hunk choice regenerates the result, a hand edit survives later hunk choices', async () => {
  const hunks = mergeText('buy milk at the shop', 'buy oat milk at the market', 'buy soy milk at the store', 'words').hunks;
  expect(hunks.filter((h) => h.kind === 'conflict')).toHaveLength(2);
  const center = fakeCenter([base('t', {
    fields: [{
      field: 'title', label: 'Title', type: 'text', unit: 'words',
      base: 'buy milk at the shop', mine: 'buy oat milk at the market', cloud: 'buy soy milk at the store', hunks,
    }],
  })]);
  await render(center);
  const result = () => byId('conflict-text-t-title').text.value;
  expect(result()).toBe('buy oat milk at the market'); // unchosen hunks read as mine
  await pick('conflict-hunk-t-title-0', 'both');
  expect(result()).toBe('buy oat soy milk at the market');
  await pick('conflict-hunk-t-title-1', 'cloud');
  expect(result()).toBe('buy oat soy milk at the store');
  // By hand, then another hunk choice: the hand edit stays.
  await act(async () => {
    const field = byId('conflict-text-t-title');
    field.text.value = 'buy oat and soy milk at the store'; // typed: the native field holds it
    field.onTextChange('buy oat and soy milk at the store');
  });
  await pick('conflict-hunk-t-title-1', 'mine');
  expect(result()).toBe('buy oat and soy milk at the store');
  await press('conflict-done');
  expect(center.resolve).toHaveBeenCalledWith('t', { kind: 'fields', choices: { title: { text: 'buy oat and soy milk at the store' } } });
});

test('a text field resolves only once every change is chosen (or it was edited by hand)', async () => {
  const hunks = mergeText('1\n2\n', '1\nb\n', '1\nc\n', 'lines').hunks;
  const center = fakeCenter([base('n', {
    fields: [{ field: 'notes', label: 'Notes', type: 'text', unit: 'lines', base: '1\n2\n', mine: '1\nb\n', cloud: '1\nc\n', hunks }],
  })]);
  await render(center);
  expect(byId('conflict-done').modifiers).toContainEqual({ name: 'disabled', args: [true] });
  await pick('conflict-hunk-n-notes-0', 'both');
  // Lines: Both puts the cloud's line under mine.
  expect(byId('conflict-text-n-notes').text.value).toBe('1\nb\nc\n');
  await press('conflict-done');
  expect(center.resolve).toHaveBeenCalledWith('n', { kind: 'fields', choices: { notes: { text: '1\nb\nc\n' } } });
});

test('an option conflict resolves with the option chosen', async () => {
  const center = fakeCenter([base('o', {
    kind: 'editedDeleted', options: [{ id: 'restore', label: 'Restore with My Edits' }, { id: 'accept', label: 'Accept Deletion' }],
  })]);
  await render(center);
  expect(texts()).toEqual(expect.arrayContaining(['Restore with My Edits', 'Accept Deletion']));
  await pick('conflict-option-o', 'accept');
  await press('conflict-done');
  expect(center.resolve).toHaveBeenCalledWith('o', { kind: 'option', option: 'accept' });
});

test('Done applies the sections that have their choices; the others stay, and the sheet stays open', async () => {
  const center = fakeCenter([
    base('a', { kind: 'deletedEdited', options: [{ id: 'delete', label: 'Delete Anyway' }, { id: 'keep', label: 'Keep Cloud Version' }] }),
    base('b', { kind: 'deletedEdited', options: [{ id: 'delete', label: 'Delete Anyway' }, { id: 'keep', label: 'Keep Cloud Version' }] }),
    base('c', { kind: 'deletedEdited', options: [{ id: 'delete', label: 'Delete Anyway' }, { id: 'keep', label: 'Keep Cloud Version' }] }),
  ], ['c']);
  const onClose = await render(center);
  await pick('conflict-option-a', 'keep');
  await pick('conflict-option-c', 'keep');
  await press('conflict-done');
  expect(center.resolve.mock.calls.map(([id]) => id)).toEqual(['a', 'c']);
  expect(byId('conflict-section-a')).toBeUndefined();
  expect(byId('conflict-section-b')).toBeDefined();
  // A failed one stays with its choice and says so.
  expect(byId('conflict-section-c')).toBeDefined();
  expect(byId('conflict-option-c').selection).toBe('keep');
  expect(texts().some((t: unknown) => typeof t === 'string' && t.startsWith('Couldn’t apply this:'))).toBe(true);
  expect(onClose).not.toHaveBeenCalled();
  expect(sheet().isPresented).toBe(true);
});

test('a refused resolution says why; another failure says what errorText says', async () => {
  const options = [{ id: 'delete', label: 'Delete Anyway' }, { id: 'keep', label: 'Keep Cloud Version' }];
  const center = fakeCenter([base('a', { kind: 'deletedEdited', options })], ['a'],
    () => new ResolutionRefused('This list is read-only.'));
  await render(center);
  await pick('conflict-option-a', 'keep');
  await press('conflict-done');
  expect(texts()).toContain('Couldn’t apply this: This list is read-only.');
  await act(async () => view.unmount());
  const other = fakeCenter([base('b', { kind: 'deletedEdited', options })], ['b'], () => new Error('internal detail'));
  await render(other);
  await pick('conflict-option-b', 'keep');
  await press('conflict-done');
  expect(texts()).toContain('Couldn’t apply this: Something went wrong.');
  expect(texts().some((t: unknown) => typeof t === 'string' && t.includes('internal detail'))).toBe(false);
});

test('Copy copies a text and never resolves anything', async () => {
  const center = fakeCenter([base('g', {
    owner: { kind: 'collections' }, kind: 'containerGone',
    object: { type: 'list', key: 'memory://w/', title: 'Work', where: 'Lists' },
    options: [{ id: 'recreate', label: 'Recreate List' }, { id: 'discard', label: 'Discard' }],
    detail: { texts: ['First', 'Second'] },
  })]);
  await render(center);
  expect(JSON.stringify(byId('conflict-copy-g-1').modifiers)).toContain('borderless');
  await press('conflict-copy-g-1');
  expect(copyText).toHaveBeenCalledWith('Second');
  expect(center.resolve).not.toHaveBeenCalled();
  await press('conflict-done'); // nothing chosen: Done does nothing either
  expect(center.resolve).not.toHaveBeenCalled();
  expect(byId('conflict-section-g')).toBeDefined();
});

test('Later closes without resolving', async () => {
  const center = fakeCenter([base('a', { kind: 'orphan', options: [{ id: 'discard', label: 'Discard' }] })]);
  const onClose = await render(center);
  await pick('conflict-option-a', 'discard');
  await press('conflict-later');
  expect(onClose).toHaveBeenCalled();
  expect(center.resolve).not.toHaveBeenCalled();
});

// Home's former refused-lists banner and gone-list Discard live here now (and the refused board create).
test.each<[string, Partial<Conflict>, string[], RegExp]>([
  ['a list gone in the cloud (#28)', {
    owner: { kind: 'collections' }, kind: 'containerGone', object: { type: 'list', key: 'u', title: 'Work', where: 'Lists' },
    options: [{ id: 'recreate', label: 'Recreate List' }, { id: 'discard', label: 'Discard' }],
  }, ['Recreate List', 'Discard'], /deleted in the cloud/],
  ['a refused list create', {
    owner: { kind: 'collections' }, kind: 'readOnly', object: { type: 'list', key: 'u', title: 'Trip', where: 'Lists' },
    options: [{ id: 'retry', label: 'Try Again' }, { id: 'discard', label: 'Discard' }], detail: { reason: 'createRefused' },
  }, ['Try Again', 'Discard'], /didn’t create this list/],
  ['a list that became read-only (#30)', {
    owner: { kind: 'collections' }, kind: 'readOnly', object: { type: 'list', key: 'u', title: 'Shared', where: 'Lists' },
    options: [{ id: 'discard', label: 'Discard' }], detail: { reason: 'becameReadOnly' },
  }, ['Discard'], /became read-only/],
  ['a list whose writes the server refused', {
    owner: { kind: 'collections' }, kind: 'readOnly', object: { type: 'list', key: 'u', title: 'Work', where: 'Lists' },
    options: [{ id: 'retry', label: 'Try Again' }, { id: 'discard', label: 'Discard' }], detail: { reason: 'refused' },
  }, ['Try Again', 'Discard'], /didn’t accept some changes in this list/],
  ['a list whose saved changes can’t be read', {
    owner: { kind: 'collections' }, kind: 'readOnly', object: { type: 'list', key: 'u', title: 'Work', where: 'Lists' },
    options: [{ id: 'discard', label: 'Discard' }], detail: { reason: 'unreadable' },
  }, ['Discard'], /list’s saved changes can’t be read/],
  ['a list deleted here and changed in the cloud (#29)', {
    owner: { kind: 'collections' }, kind: 'containerDeleteChanged', object: { type: 'list', key: 'u', title: 'Work', where: 'Lists' },
    options: [{ id: 'delete', label: 'Delete Anyway' }, { id: 'keep', label: 'Keep List' }],
  }, ['Delete Anyway', 'Keep List'], /You deleted this list here/],
  ['a refused board create', {
    owner: { kind: 'boards' }, kind: 'readOnly', object: { type: 'board', key: '-1', title: 'Plans', where: 'Boards' },
    options: [{ id: 'retry', label: 'Try Again' }, { id: 'discard', label: 'Discard' }], detail: { reason: 'createRefused' },
  }, ['Try Again', 'Discard'], /didn’t create this board/],
  ['a board created here whose saved changes can’t be read', {
    owner: { kind: 'boards' }, kind: 'readOnly', object: { type: 'board', key: '-1', title: 'Plans', where: 'Boards' },
    options: [{ id: 'discard', label: 'Discard' }], detail: { reason: 'unreadable' },
  }, ['Discard'], /board’s saved changes can’t be read/],
  ['lost edit rights on a board (#48)', {
    owner: { kind: 'board', id: 7 }, kind: 'readOnly', object: { type: 'board', key: '7', title: 'Plans', where: 'Boards' },
    options: [{ id: 'retry', label: 'Try Again' }, { id: 'discard', label: 'Discard' }],
  }, ['Try Again', 'Discard'], /can no longer change this board/],
])('%s: its named options, its copy, and resolving with each', async (_name, extra, labels, copy) => {
  const conflict = base('x', extra);
  const center = fakeCenter([conflict]);
  await render(center);
  expect(texts()).toEqual(expect.arrayContaining(labels));
  expect(texts().some((t: unknown) => typeof t === 'string' && copy.test(t))).toBe(true);
  const last = conflict.options!.at(-1)!.id;
  await pick('conflict-option-x', last);
  await press('conflict-done');
  expect(center.resolve).toHaveBeenCalledWith('x', { kind: 'option', option: last });
});

test('end to end: Keep List on a list deleted here and changed in the cloud keeps it (#29)', async () => {
  const WORK = 'memory://demo/work/';
  const todos = new MemoryTodoStore(WORK, []);
  const seeded = new Date('2026-12-15T11:00:00Z');
  const task = (uid: string, title: string) => ({ uid, title, tags: [], completed: false, sortOrder: 1 });
  todos.seed('report', createTodoIcs(task('report', 'Report'), seeded), WORK);
  const lists = new MemoryListCollections([{ url: WORK, displayName: 'Work', readOnly: false, order: 1 }], (url) => todos.addList(url));
  const conflicts = new ConflictCenter(new MemorySyncStore());
  const store = new AccountStore({ todos, lists, local: new MemoryKeyValueStore(), records: new MemorySyncStore(), conflicts });
  await store.refresh();
  todos.seed('new', createTodoIcs(task('new', 'Added elsewhere'), seeded), WORK);
  store.collections.remove(WORK);
  await store.flush();
  await store.collections.settled();
  const id = conflictId({ kind: 'collections' }, WORK, 'containerDeleteChanged');
  expect(conflicts.has(id)).toBe(true);

  const onClose = await render(conflicts);
  expect(texts()).toEqual(expect.arrayContaining(['Delete Anyway', 'Keep List']));
  await pick(`conflict-option-${id}`, 'keep');
  await press('conflict-done');
  await store.sync();
  await store.collections.settled();
  expect(conflicts.has(id)).toBe(false);
  expect(store.isBrowseable(WORK)).toBe(true);
  expect(onClose).toHaveBeenCalled();
  store.dispose?.();
});

test('the Affected list shows the items a choice touches (e.g. new children, #18)', async () => {
  const center = fakeCenter([base('d', {
    kind: 'deletedEdited', options: [{ id: 'delete', label: 'Delete Anyway' }, { id: 'keep', label: 'Keep Cloud Version' }],
    detail: { affected: ['Buy bread', ''], keys: ['b', 'c'] },
  })]);
  await render(center);
  const t = texts();
  expect(t.indexOf('Affected')).toBeGreaterThan(-1);
  expect(t.slice(t.indexOf('Affected') + 1, t.indexOf('Affected') + 3)).toEqual(['Buy bread', 'Untitled']);
});

test('the merged result keeps titles as typed and capitalises prose (notes, descriptions)', async () => {
  const text = (unit: 'words' | 'lines', field: string) => ({
    field, label: field, type: 'text' as const, unit, base: 'a', mine: 'b', cloud: 'c',
    hunks: mergeText('a', 'b', 'c', unit).hunks,
  });
  await render(fakeCenter([base('t', { fields: [text('words', 'title'), text('lines', 'notes')] })]));
  const caps = (id: string) => byId(id).modifiers.some((m: { name: string }) => m.name === 'textInputAutocapitalization');
  expect(caps('conflict-text-t-title')).toBe(true);
  expect(caps('conflict-text-t-notes')).toBe(false);
});
