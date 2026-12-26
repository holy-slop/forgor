import { LocalMeta, MemoryKeyValueStore } from '../../local';
import type { Row } from '../../store/types';
import type { Conflict, Resolution } from '../../sync/conflicts';
import { MemorySyncStore } from '../../sync/store';
import type { Timers } from '../../timers';
import { Workspace } from '../../workspace';
import { SEEDED } from '../conflictSeed';
import { DEMO_DECK } from '../deckBoard';
import { DEMO_LIST, DEMO_TASKS } from '../sampleTasks';
import { createDemoServer, type DemoServer } from '../server';

/**
 * A fresh demo server starts with a conflict of every kind the editor shows that edits on two
 * sides can make, plus one reminder and one card kept as copies (docs/development.md, "Demo
 * conflicts"), made by the real pieces: a pass, edits here through the store, other edits on the
 * memory servers, a pass. So each one is held by its owner and resolves as on an account.
 */

const NOW = new Date(2026, 11, 15, 12, 0);
/** Timers that never fire: the seed drives its own passes. */
const idle: Timers = { set: () => () => undefined };

let workspace: Workspace;
let server: DemoServer;
let records: MemorySyncStore;

async function seeded(): Promise<void> {
  records = new MemorySyncStore();
  server = await createDemoServer({ now: () => NOW, records, timers: idle });
  workspace = new Workspace({ records, meta: new LocalMeta(new MemoryKeyValueStore()), now: () => NOW.toISOString(), timers: idle });
  await workspace.start();
  await workspace.connect(server.adapter, { account: server.account });
  await server.seedConflicts(workspace);
}

afterEach(async () => {
  await workspace?.disconnect();
  workspace?.dispose();
});

const conflicts = () => workspace.conflicts.getSnapshot().conflicts;
/** "type kind", with the clashing fields of a `fields` conflict and the archived variant of a card's. */
const named = (c: Conflict) => [
  c.object.type, c.kind, ...(c.fields?.map((f) => f.field) ?? []),
  ...(c.options?.some((o) => o.id === 'keepArchived') ? ['archived'] : []),
].join(' ');
const find = (name: string) => conflicts().find((c) => named(c) === name);
const tables = () => workspace.store.getState().tables;
const rows = <T>(table: ReadonlyMap<string, Row<T>>) => [...table.values()];

const KINDS = [
  'task fields schedule',
  'task editedDeleted',
  'task deletedEdited',
  'task moveClash',
  'list fields name',
  'list containerGone',
  'list containerDeleteChanged',
  'list readOnly',
  'board fields title',
  'board containerGone',
  'board containerDeleteChanged',
  'stack fields title',
  'stack editedDeleted',
  'stack containerDeleteChanged',
  'label fields title',
  'label editedDeleted',
  'card fields duedate',
  'card editedDeleted',
  'card editedDeleted archived',
  'card deletedEdited',
  'card moveClash',
  'card containerGone',
  'comment editedDeleted',
  'comment containerGone',
];

it('starts with one conflict of every kind, each held by its owner', async () => {
  await seeded();
  expect(conflicts().map(named).sort()).toEqual([...KINDS].sort());
  // The rows show the triangle: their owners hold them.
  const held = new Set(conflicts().map((c) => c.id));
  const holding = [...rows(tables().tasks), ...rows(tables().cards), ...rows(tables().columns), ...rows(tables().labels)]
    .map((row) => row.sync?.held).filter((id): id is string => !!id && held.has(id));
  expect(holding.length).toBeGreaterThanOrEqual(10);
  const payRent = rows(tables().tasks).find((row) => row.data.task.uid === DEMO_TASKS.payRent)!;
  expect(payRent.sync?.held).toBe(find('task fields schedule')!.id);
  // Nothing is offline: the demo ends online and every pass went through.
  expect(server.faults.online).toBe(true);
  expect(workspace.status.offline).toBe(false);
});

it('asks before deleting the board whose cards the cloud added to and changed (#47)', async () => {
  await seeded();
  expect(find('board containerDeleteChanged')?.detail?.affected?.slice().sort()).toEqual(['Book a DJ', SEEDED.cloud.partyCardTitle].sort());
});

it('keeps both versions of the reminder whose title clashed, and of the card whose description clashed', async () => {
  await seeded();
  const titles = rows(tables().tasks).map((row) => row.data.task.title);
  expect(titles.filter((t) => t.endsWith(' (copy)'))).toEqual([`${SEEDED.mine.tripTitle} (copy)`]);
  expect(titles).toContain(SEEDED.cloud.tripTitle);
  const cards = rows(tables().cards).map((row) => row.data);
  expect(cards.filter((c) => c.title.endsWith(' (copy)')).map((c) => c.title)).toEqual(['Draft the announcement (copy)']);
  const copy = cards.find((c) => c.title === 'Draft the announcement (copy)')!;
  expect(copy.description).toContain(SEEDED.mine.announcementLine);
  // Their notices wait on the list's and the board's screens.
  const list = workspace.existingListSession(rows(tables().lists).find((row) => row.data.name === DEMO_LIST.displayName)!.data.id);
  expect(list?.getSnapshot().notice).toContain(`Yours is now "${SEEDED.mine.tripTitle} (copy)".`);
  const board = workspace.existingBoardSession(rows(tables().boards).find((row) => row.data.title === 'Launch Plan')!.data.id);
  expect(board?.getSnapshot().notice).toContain('Yours is now "Draft the announcement (copy)".');
  // The copies were sent: the servers have them too.
  await workspace.persisted();
  const saved = JSON.stringify(await records.get('demo/todos')) + JSON.stringify(await records.get('demo/deck'));
  expect(saved).toContain(`${SEEDED.mine.tripTitle} (copy)`);
  expect(saved).toContain('Draft the announcement (copy)');
});

it('looks like sample data apart from the conflicts: the sample lists and boards are there', async () => {
  await seeded();
  const lists = rows(tables().lists).filter((row) => !row.sync?.deleted).map((row) => row.data.name);
  expect(lists).toEqual(expect.arrayContaining([DEMO_LIST.displayName, 'Groceries', 'Work']));
  const boards = rows(tables().boards).filter((row) => !row.sync?.deleted).map((row) => row.data.title);
  expect(boards).toContain('Launch Plan');
  const venue = rows(tables().cards).find((row) => (row.sync?.remote as { id?: number } | undefined)?.id === DEMO_DECK.cards.venue);
  expect(venue?.data.title).toBe('Pick a venue');
});

it('refuses to seed a workspace connected to another backend, before it changes anything', async () => {
  records = new MemorySyncStore();
  server = await createDemoServer({ now: () => NOW, records, timers: idle });
  workspace = new Workspace({ records, meta: new LocalMeta(new MemoryKeyValueStore()), now: () => NOW.toISOString(), timers: idle });
  await workspace.start();
  await workspace.connect({ ...server.adapter, id: 'other' }, { account: server.account });
  await expect(server.seedConflicts(workspace)).rejects.toThrow('The demo seed needs the demo server connected');
  const boards = (await server.adapter.boards!.listContainers()).map((b) => b.ref.id);
  expect(boards).not.toContain(SEEDED.deck.website);
  expect(conflicts()).toEqual([]);
});

it('a restored server, or one asked for a clean start, does not start with conflicts', async () => {
  records = new MemorySyncStore();
  const fresh = await createDemoServer({ now: () => NOW, records, timers: idle });
  expect(fresh.startsWithConflicts).toBe(true);
  const restored = await createDemoServer({ now: () => NOW, records, timers: idle });
  expect(restored.startsWithConflicts).toBe(false);
  const clean = await createDemoServer({ now: () => NOW, records: new MemorySyncStore(), timers: idle, conflicts: false });
  expect(clean.startsWithConflicts).toBe(false);
});

/** Each conflict's first choice ("mine") or its last one (the cloud's, or the way that drops mine). */
const choice = (c: Conflict, side: 'mine' | 'cloud'): Resolution => {
  if (c.kind === 'fields') return { kind: 'fields', choices: Object.fromEntries(c.fields!.map((f) => [f.field, side])) };
  const options = c.options!;
  return { kind: 'option', option: (side === 'mine' ? options[0] : options[options.length - 1]).id };
};

test.each(['mine', 'cloud'] as const)('choosing %s for every conflict leaves nothing waiting', async (side) => {
  await seeded();
  for (let round = 0; round < 3 && conflicts().length; round++) {
    for (const c of conflicts()) await workspace.conflicts.resolve(c.id, choice(c, side));
    await workspace.sync({ full: true });
    await workspace.sync({ full: true });
  }
  expect(conflicts().map(named)).toEqual([]);
  expect(workspace.pending('demo').unsent).toBe(0);
});
