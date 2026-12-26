import { createTodoIcs, parseTodo, shiftDay, updateTodoIcs, SORT_ORDER_STEP, type Task } from '../../model';
import type { TaskListInfo } from '../caldav';
import { fromDeckDate, toDeckDate } from '../deck/dates';
import type { MemoryDeckServer } from '../deck/memoryServer';
import type { DeckRequest } from '../deck/transport';
import type { MemoryTodoStore } from '../memoryStore';
import {
  addComment, deleteBoard, deleteCard, deleteColumn, editComment, moveCard, renameColumn, updateBoard, updateCard, updateLabel,
} from '../store/boards';
import { deleteList, deleteTasks, moveTasks, updateList, updateTask } from '../store/lists';
import type { TableName } from '../store/types';
import type { Workspace } from '../workspace';
import type { MemoryListCollections } from './collections';
import { DEMO_DECK } from './deckBoard';
import { DEMO_LIST, DEMO_TASKS, GROCERIES, HOME, WORK } from './sampleTasks';

const list = (slug: string, displayName: string, color: string, order: number): TaskListInfo =>
  ({ url: `memory://demo/${slug}/`, displayName, color, order, readOnly: false });

/** What the seeded conflicts are made of: the lists, tasks, boards and texts the tests look for. */
export const SEEDED = {
  /** Lists only the seed adds, after the sample lists. */
  lists: {
    /** Deleted in the cloud while a change waits here (#28): list containerGone. */
    bookClub: list('book-club', 'Book Club', '#FF2D55', 10),
    /** Deleted here while the cloud added a reminder (#29): list containerDeleteChanged. */
    oldProjects: list('old-projects', 'Old Projects', '#8E8E93', 11),
    /** Shared read-only now while a change waits here (#30): list readOnly. */
    chores: list('family-chores', 'Family Chores', '#5AC8FA', 12),
  },
  tasks: {
    /** Deleted here, edited in the cloud (#15): task deletedEdited. */
    expenses: 'demo-expenses',
    /** Moved here to Reminders, moved in the cloud to Home (#22): task moveClash. */
    pears: 'demo-pears',
    bookClub: 'demo-book-club-pick',
    oldProjects: 'demo-old-projects-site',
    addedToOldProjects: 'demo-old-projects-photos',
    chore: 'demo-chore-bins',
  },
  deck: {
    /** A column on Launch Plan a card is moved into here, deleted in the cloud (#41): card containerGone. */
    ideas: 313,
    /** Website Refresh: the board renamed on both sides (#47), its columns and tags. */
    website: 302,
    backlog: 351,
    thisWeek: 352,
    /** Renamed here, deleted in the cloud (#52): stack editedDeleted. */
    later: 353,
    /** Deleted here while the cloud added a card (#44): stack containerDeleteChanged. */
    oldDesigns: 354,
    oldMockups: 381,
    /** Renamed on both sides (#46): label fields. */
    copyLabel: 341,
    /** Renamed here, deleted in the cloud (#53): label editedDeleted. */
    bugLabel: 342,
    designLabel: 343,
    /** A comment added here on a card deleted in the cloud (#50): comment containerGone. */
    faq: 382,
    footer: 383,
    hero: 384,
    /** Deleted in the cloud while a card edit waits here (#47): board containerGone. */
    offsite: 303,
    offsiteStack: 361,
    offsiteCard: 371,
    /** Deleted here while the cloud added a card and retitled another (#47): board containerDeleteChanged. */
    party: 304,
    partyStack: 362,
    partyCard: 372,
    /** My own comment on the announcement, edited here and deleted elsewhere (#49): comment editedDeleted. */
    ownComment: 202,
  },
  /** The texts changed here. */
  mine: {
    tripTitle: 'Plan a summer trip',
    dentistTitle: 'Call the dentist about the filling',
    homeName: 'Household',
    announcementLine: '- Who it helps most',
    tshirtsTitle: 'Order team hoodies',
    websiteTitle: 'Website Relaunch',
    thisWeekTitle: 'Now',
    copyTitle: 'Writing',
    comment: 'Yes, it is in the outline now, under What changed.',
    faqComment: 'Include the pricing questions.',
  },
  /** The texts changed in the cloud. */
  cloud: {
    tripTitle: 'Plan the ski trip',
    expensesTitle: 'Submit expenses with receipts',
    homeName: 'Home & Garden',
    announcementLine: '- Who it helps first',
    websiteTitle: 'Website Redesign',
    thisWeekTitle: 'In progress',
    copyTitle: 'Content',
    addedCard: 'Keep the 2019 logo files',
    partyCardTitle: 'Find a venue by the lake',
  },
} as const;

export interface ConflictSeedTarget {
  /** The device's workspace, connected to the demo server (`backend`). */
  workspace: Workspace;
  /** The demo adapter's id: the device's rows of this server. */
  backend: string;
  /** The memory servers, written to as another device would (no request, not stopped offline). */
  todos: MemoryTodoStore;
  lists: MemoryListCollections;
  deck: MemoryDeckServer;
  /** The sample data's "today" and the cloud edits' stamp. */
  now: Date;
}

/**
 * The demo's starting conflicts (docs/development.md, "Demo conflicts"): one of every kind the
 * Sync Issues editor shows that edits on two sides can make, plus one reminder and one card kept
 * as copies (decision 13), made the way they happen on an account: the device syncs, another
 * device changes things in the cloud, the device changes the same things before its next pass,
 * then it syncs. So each conflict is recorded and held by its real owner and resolves as on an
 * account. The edits here and in the cloud are made with no pass in between (nothing awaits
 * between the cloud's last edit and the device's one transaction). Kinds that need a server
 * refusal, an unreadable record, a sign-in again (#54) or a change in the cloud during a move to
 * this iPhone (#55) are not made. Throws when something it needs is missing (the caller then
 * starts a clean demo).
 */
export async function seedConflicts(target: ConflictSeedTarget): Promise<void> {
  // Never over another backend's workspace: it would change that one's rows.
  if (target.workspace.backend?.id !== target.backend) throw new Error('The demo seed needs the demo server connected');
  addCloudData(target);
  await target.workspace.sync({ full: true });
  const device = deviceRows(target);
  await editInCloud(target);
  editHere(target, device);
  // The second pass meets the conflicts and makes the copies; the third sends the copies.
  await target.workspace.sync({ full: true });
  await target.workspace.sync({ full: true });
  await target.workspace.persisted();
}

const ics = (uid: string, title: string, order: number, now: Date) =>
  createTodoIcs({ uid, title, completed: false, tags: [], sortOrder: order * SORT_ORDER_STEP }, now);

/** The lists, reminders, boards, columns, tags and cards only the seed uses, as if made elsewhere before the demo began. */
function addCloudData({ todos, lists, deck, now }: ConflictSeedTarget) {
  const { bookClub, oldProjects, chores } = SEEDED.lists;
  const t = SEEDED.tasks;
  for (const info of [bookClub, oldProjects, chores]) lists.add(info, info.url.split('/').at(-2));
  todos.seed(t.bookClub, ics(t.bookClub, 'Pick the next book', 1, now), bookClub.url);
  todos.seed(t.oldProjects, ics(t.oldProjects, 'Archive the old website', 1, now), oldProjects.url);
  todos.seed(t.chore, ics(t.chore, 'Take out the bins', 1, now), chores.url);

  const d = SEEDED.deck;
  deck.addStack(DEMO_DECK.board, { id: d.ideas, title: 'Ideas', order: 3 });

  deck.addBoard({
    id: d.website, title: 'Website Refresh', color: '31CC7C', labels: [
      { id: d.copyLabel, title: 'Copy', color: '317CCC' },
      { id: d.bugLabel, title: 'Bug', color: 'E9322D' },
      { id: d.designLabel, title: 'Design', color: '9B59B6' },
    ],
  });
  deck.addStack(d.website, { id: d.backlog, title: 'Backlog', order: 0 });
  deck.addStack(d.website, { id: d.thisWeek, title: 'This week', order: 1 });
  deck.addStack(d.website, { id: d.later, title: 'Later', order: 2 });
  deck.addStack(d.website, { id: d.oldDesigns, title: 'Old designs', order: 3 });
  deck.addCard(d.backlog, { id: d.faq, title: 'Write the FAQ', labelIds: [d.copyLabel] });
  deck.addCard(d.backlog, { id: d.footer, title: 'Fix the footer links', labelIds: [d.bugLabel] });
  deck.addCard(d.thisWeek, { id: d.hero, title: 'New hero image', labelIds: [d.designLabel] });
  deck.addCard(d.oldDesigns, { id: d.oldMockups, title: 'Old homepage mockups' });

  deck.addBoard({ id: d.offsite, title: 'Team Offsite', color: 'F1DB50', labels: [] });
  deck.addStack(d.offsite, { id: d.offsiteStack, title: 'To do', order: 0 });
  deck.addCard(d.offsiteStack, { id: d.offsiteCard, title: 'Book the cabin' });

  deck.addBoard({ id: d.party, title: 'Summer Party', color: 'FF7A66', labels: [] });
  deck.addStack(d.party, { id: d.partyStack, title: 'Ideas', order: 0 });
  deck.addCard(d.partyStack, { id: d.partyCard, title: 'Find a venue' });
}

type Remote = { id?: number; href?: string };

/** The device's rows of this server, by their server identity, read after the first pass. */
function deviceRows({ workspace, backend }: ConflictSeedTarget) {
  const tables = workspace.store.getState().tables;
  const find = (table: TableName, matches: (remote: Remote) => boolean, what: string): string => {
    for (const [id, row] of tables[table] as ReadonlyMap<string, { sync?: { backend: string; remote?: unknown } }>) {
      if (row.sync?.backend === backend && row.sync.remote && matches(row.sync.remote as Remote)) return id;
    }
    throw new Error(`The demo seed found no ${what}`);
  };
  const byId = (table: TableName, remote: number) => find(table, (r) => r.id === remote, `${table} ${remote}`);
  const byHref = (info: TaskListInfo) => find('lists', (r) => r.href === info.url, 'list');
  return {
    list: byHref,
    board: (remote: number) => byId('boards', remote),
    column: (remote: number) => byId('columns', remote),
    card: (remote: number) => byId('cards', remote),
    label: (remote: number) => byId('labels', remote),
    comment: (remote: number) => byId('comments', remote),
  };
}

type Device = ReturnType<typeof deviceRows>;

/** The device's changes, in one transaction through the store as the screens make them: each waits for the next pass. */
function editHere({ workspace, now }: ConflictSeedTarget, device: Device) {
  const t = DEMO_TASKS;
  const s = SEEDED;
  const reminders = device.list(DEMO_LIST);
  const payRent = workspace.task(reminders, t.payRent);
  const { cards, stacks } = DEMO_DECK;
  const card = (remote: number) => workspace.store.getState().tables.cards.get(device.card(remote))!.data;
  const announcement = card(cards.announcement).description;
  const venueDue = card(cards.venue).due;
  const analytics = card(cards.analytics).description;
  if (!payRent?.due || !venueDue || !announcement.includes('- Who it helps') || !analytics.includes('- [ ] Sign-ups')) {
    throw new Error('The demo seed found the sample data changed');
  }
  const ids = {
    work: device.list(WORK), groceries: device.list(GROCERIES), home: device.list(HOME),
    bookClub: device.list(s.lists.bookClub), chores: device.list(s.lists.chores), oldProjects: device.list(s.lists.oldProjects),
    announcement: device.card(cards.announcement), venue: device.card(cards.venue), tshirts: device.card(cards.tshirts),
    photographer: device.card(cards.photographer), roadmap: device.card(cards.roadmap), pricing: device.card(cards.pricing),
    analytics: device.card(cards.analytics), doing: device.column(stacks.doing), ideas: device.column(s.deck.ideas),
    comment: device.comment(s.deck.ownComment), website: device.board(s.deck.website), thisWeek: device.column(s.deck.thisWeek),
    later: device.column(s.deck.later), oldDesigns: device.column(s.deck.oldDesigns), copyLabel: device.label(s.deck.copyLabel),
    bugLabel: device.label(s.deck.bugLabel), faq: device.card(s.deck.faq), offsiteCard: device.card(s.deck.offsiteCard),
    party: device.board(s.deck.party),
  };

  workspace.store.transact((tx) => {
    // Reminders: a title both sides changed where the other did (a copy), a date both changed, a
    // title changed here of a reminder deleted in the cloud, a delete here of one edited in the
    // cloud, a move here of one moved elsewhere in the cloud.
    updateTask(tx, reminders, t.planTrip, { title: s.mine.tripTitle });
    updateTask(tx, reminders, t.payRent, { due: shiftDay(payRent.due!, 1) });
    updateTask(tx, reminders, t.callDentist, { title: s.mine.dentistTitle });
    deleteTasks(tx, ids.work, [s.tasks.expenses], 'user');
    moveTasks(tx, ids.groceries, s.tasks.pears, reminders);
    // Lists: one renamed on both sides, one deleted in the cloud, one deleted here, one shared read-only now.
    updateList(tx, ids.home, { name: s.mine.homeName });
    updateTask(tx, ids.bookClub, s.tasks.bookClub, { title: 'Pick the March book' });
    updateTask(tx, ids.chores, s.tasks.chore, { title: 'Take out the recycling' });
    deleteList(tx, ids.oldProjects);
    // Launch Plan: a description both changed on one line (a copy), a due date both changed, a card
    // edited here and deleted in the cloud, one deleted here and edited in the cloud, one moved on
    // both sides, one moved here into a column the cloud deleted, one edited here and archived in
    // the cloud, my comment edited here and deleted elsewhere.
    updateCard(tx, ids.announcement, { description: announcement.replace('- Who it helps', s.mine.announcementLine) });
    updateCard(tx, ids.venue, { due: shiftDay(venueDue, 1) });
    updateCard(tx, ids.tshirts, { title: s.mine.tshirtsTitle });
    deleteCard(tx, ids.photographer);
    moveCard(tx, ids.roadmap, ids.doing, 0);
    moveCard(tx, ids.pricing, ids.ideas, 0);
    updateCard(tx, ids.analytics, { description: analytics.replace('- [ ] Sign-ups', '- [x] Sign-ups') });
    editComment(tx, ids.comment, s.mine.comment);
    // Website Refresh: renamed on both sides, a column renamed on both sides, a column renamed here
    // and deleted in the cloud, a column deleted here that the cloud added a card to, a tag renamed
    // on both sides, a tag renamed here and deleted in the cloud, a comment on a card the cloud deleted.
    updateBoard(tx, ids.website, { title: s.mine.websiteTitle });
    renameColumn(tx, ids.thisWeek, s.mine.thisWeekTitle);
    renameColumn(tx, ids.later, 'Someday');
    deleteColumn(tx, ids.oldDesigns);
    updateLabel(tx, ids.copyLabel, { title: s.mine.copyTitle });
    updateLabel(tx, ids.bugLabel, { title: 'Fix' });
    addComment(tx, ids.faq, s.mine.faqComment, now.toISOString());
    // Team Offsite: a card edit waits while the cloud deletes the board; Summer Party: deleted here
    // while the cloud added a card and retitled another.
    updateCard(tx, ids.offsiteCard, { title: 'Book the lakeside cabin' });
    deleteBoard(tx, ids.party);
  });
}

/** Another device's changes, made in the cloud since the device's first pass. */
async function editInCloud({ todos, lists, deck, now }: ConflictSeedTarget) {
  const t = DEMO_TASKS;
  const s = SEEDED;
  const url = (info: TaskListInfo, uid: string) => `${info.url}${uid}.ics`;
  const edit = (info: TaskListInfo, uid: string, patch: (task: Task) => Partial<Task>) =>
    todos.tamper(url(info, uid), (text) => {
      const cloud = parseTodo(text)!.task;
      return updateTodoIcs(text, cloud, { ...cloud, ...patch(cloud) }, now).ics;
    });

  edit(DEMO_LIST, t.planTrip, () => ({ title: s.cloud.tripTitle }));
  edit(DEMO_LIST, t.payRent, (cloud) => ({ due: shiftDay(cloud.due!, 4) }));
  todos.tamperDelete(url(DEMO_LIST, t.callDentist));
  edit(WORK, s.tasks.expenses, () => ({ title: s.cloud.expensesTitle }));
  if (!todos.tamperMove(url(GROCERIES, s.tasks.pears), HOME.url)) throw new Error('The demo seed could not move a reminder');
  await lists.updateList(HOME.url, { displayName: s.cloud.homeName });
  lists.remove(s.lists.bookClub.url);
  todos.seed(s.tasks.addedToOldProjects, ics(s.tasks.addedToOldProjects, 'Move the photos to Files', 2, now), s.lists.oldProjects.url);
  lists.setReadOnly(s.lists.chores.url, true);

  const { board, cards, stacks } = DEMO_DECK;
  const d = s.deck;
  const serve = (api: DeckRequest['api'], method: DeckRequest['method'], path: string, body?: unknown) =>
    deck.serve({ api, method, path, body });
  const cardPath = (id: number) => {
    const c = deck.card(id)!;
    return `/boards/${c.boardId}/stacks/${c.stackId}/cards/${id}`;
  };
  /** A full card PUT as another client sends it, with `patch` over the card as the cloud has it. */
  const putCard = (id: number, patch: { title?: string; description?: string; duedate?: string | null }) => {
    const c = deck.card(id)!;
    serve('rest', 'PUT', cardPath(id), {
      title: c.title, type: c.type, owner: c.owner, description: c.description, order: c.order,
      duedate: c.duedate, startdate: c.startdate, done: c.done, ...patch,
    });
  };

  const announcement = deck.card(cards.announcement)!.description;
  putCard(cards.announcement, { description: announcement.replace('- Who it helps', s.cloud.announcementLine) });
  putCard(cards.venue, { duedate: toDeckDate(shiftDay(fromDeckDate(deck.card(cards.venue)!.duedate)!, 4)) });
  serve('rest', 'DELETE', cardPath(cards.tshirts));
  putCard(cards.photographer, { description: 'Ask **three** studios for a quote.' });
  serve('ocs', 'PUT', `/apps/deck/api/v1.0/cards/${cards.roadmap}/reorder`, { stackId: stacks.done, order: 0 });
  serve('rest', 'DELETE', `/boards/${board}/stacks/${d.ideas}`);
  serve('rest', 'PUT', `${cardPath(cards.analytics)}/archive`);
  serve('ocs', 'DELETE', `/apps/deck/api/v1.0/cards/${cards.announcement}/comments/${d.ownComment}`);

  serve('rest', 'PUT', `/boards/${d.website}`, { title: s.cloud.websiteTitle, color: deck.board(d.website)!.color });
  serve('rest', 'PUT', `/boards/${d.website}/stacks/${d.thisWeek}`, { title: s.cloud.thisWeekTitle, order: 1 });
  serve('rest', 'DELETE', `/boards/${d.website}/stacks/${d.later}`);
  serve('rest', 'POST', `/boards/${d.website}/stacks/${d.oldDesigns}/cards`, { title: s.cloud.addedCard, type: 'plain', order: 1 });
  serve('rest', 'PUT', `/boards/${d.website}/labels/${d.copyLabel}`, { title: s.cloud.copyTitle, color: '317CCC' });
  serve('rest', 'DELETE', `/boards/${d.website}/labels/${d.bugLabel}`);
  serve('rest', 'DELETE', cardPath(d.faq));

  serve('rest', 'DELETE', `/boards/${d.offsite}`);
  serve('rest', 'POST', `/boards/${d.party}/stacks/${d.partyStack}/cards`, { title: 'Book a DJ', type: 'plain', order: 1 });
  putCard(d.partyCard, { title: s.cloud.partyCardTitle });
}
