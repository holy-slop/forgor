/**
 * Manual integration run of the sync engine against the real Nextcloud Deck: a `Workspace` over
 * in-memory storage, connected to the Nextcloud boards adapter, syncs a throwaway board named
 * "Spike Test <timestamp>". It creates the board with two columns and a tag, adds a card with a
 * due date and the tag, merges a local rename with another client's description edit, keeps both
 * versions of a description edited on both sides (a "… (copy)" card and the notice), moves the
 * card to the other column, posts a comment once and deletes the board again. Then a device board
 * "Spike Test Relocate <timestamp>" with a column, a card and a comment moves to Nextcloud and,
 * after another client's edit, back to the device (the location change: pulled, deleted on the
 * server, kept here). A `finally` deletes every board of this run, also on failure (Deck keeps a
 * deleted board as a soft-deleted row until its cron job purges it).
 *
 * Only boards whose title starts with "Spike Test" are synced (`includeBoard`), and every Deck
 * write, the app's and the other client's, goes through scripts/lib/deckScope.ts, which allows the
 * standing "Spike Test" board and throwaway "Spike Test…" boards only, and deletes only boards this
 * run created. Output is step names and pass/fail only: failures show an error category, never a
 * raw message, a URL or a title.
 *
 *   npm run nc:boards
 */
import { createBoardsBackend } from '../src/data/backends/nextcloud';
import type { BackendAdapter } from '../src/data/backends/types';
import { createDeckClient, writeCardFields, type CardRef, type DeckApi, type DeckBoard, type DeckCard } from '../src/data/deck';
import { sameDue } from '../src/data/deck/merge';
import type { BoardSync, CardSync, ColumnSync, CommentSync, LabelSync } from '../src/data/engine/types';
import { errorCategory } from '../src/data/errorText';
import { LocalMeta, MemoryKeyValueStore } from '../src/data/local';
import { createBoard } from '../src/data/store/boards';
import { MemorySyncStore } from '../src/data/sync/store';
import { copyNotice } from '../src/data/taskConflicts';
import { Workspace } from '../src/data/workspace';
import { copyTitle } from '../src/model';
import { findTestBoard, testScopedDeck } from './lib/deckScope';
import { loadAccount } from './lib/localConfig';
import { isTestName, OutsideTestScopeError, TEST_PREFIX } from './lib/testScope';

/** A failed expectation; its message is fixed text written here, safe to print. */
class StepFailure extends Error {}

const results: { step: string; ok: boolean }[] = [];

function check(step: string, ok: boolean, detail = '') {
  results.push({ step, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${step}${detail ? `  (${detail})` : ''}`);
}

/** What a failure may show: our own fixed messages, the guard's refusal, or an error category. */
function safeDetail(error: unknown): string {
  if (error instanceof StepFailure) return error.message;
  if (error instanceof OutsideTestScopeError) return 'refused by the test scope guard';
  return errorCategory(error);
}

function need(condition: unknown, message: string): asserts condition {
  if (!condition) throw new StepFailure(message);
}

const account = loadAccount();
const runId = Date.now().toString(36);
const STAMP = new Date().toISOString().slice(0, 19).replace('T', ' ');
const BOARD_TITLE = `${TEST_PREFIX} ${STAMP}`;
const RELOCATE_TITLE = `${TEST_PREFIX} Relocate ${STAMP}`;
const RELOCATE_COLUMN = `${TEST_PREFIX} Relocate column`;
const RELOCATE_CARD = `${TEST_PREFIX} Relocate card`;
const RELOCATE_COMMENT = `${TEST_PREFIX} Relocate comment ${runId}`;
const RELOCATE_DESCRIPTION = 'Description from another client before the move';
const COLUMN_A = `${TEST_PREFIX} A`;
const COLUMN_B = `${TEST_PREFIX} B`;
const TAG = `${TEST_PREFIX} tag`;
const CARD = `${TEST_PREFIX} card`;
const RENAMED = `${TEST_PREFIX} card renamed`;
const DUE = '2027-01-15';
const OTHER_DESCRIPTION = 'Description from another client';
const CLOUD_DESCRIPTION = 'Description changed in the cloud';
const MINE_DESCRIPTION = 'Description changed on this iPhone';
const COMMENT = `${TEST_PREFIX} comment ${runId}`;

const inScope = (board: DeckBoard) => isTestName(board.title);

/** The app's side: the boards adapter over its own Deck client, guarded. */
const appDeck: DeckApi = testScopedDeck(createDeckClient(account));
const adapter: BackendAdapter = {
  id: 'nextcloud',
  label: 'Nextcloud',
  boards: createBoardsBackend(appDeck, { includeBoard: inScope }),
};

/** Another client (the web app, say): a raw Deck client on its own connection, guarded the same way. */
const other: DeckApi = testScopedDeck(createDeckClient(account));

/** Categories only (`WorkspaceOptions.log`): safe to print. */
const workspace = new Workspace({
  records: new MemorySyncStore(),
  meta: new LocalMeta(new MemoryKeyValueStore()),
  log: (message) => console.log(`LOG   ${message}`),
});

const tables = () => workspace.store.getState().tables;
const boardRows = () => [...tables().boards].filter(([, row]) => !row.sync?.deleted);
const remoteBoardOf = (boardId: string) => (tables().boards.get(boardId)?.sync as BoardSync | undefined)?.remote?.id;
const remoteColumnOf = (columnId: string) => (tables().columns.get(columnId)?.sync as ColumnSync | undefined)?.remote?.id;
const remoteLabelOf = (labelId: string) => (tables().labels.get(labelId)?.sync as LabelSync | undefined)?.remote?.id;

/** The card's server address, as the device holds it. */
function cardRef(boardId: string, cardId: string): CardRef {
  const board = remoteBoardOf(boardId);
  const remote = (tables().cards.get(cardId)?.sync as CardSync | undefined)?.remote;
  need(board !== undefined && remote, 'the card has no server address on the device');
  return { boardId: board, stackId: remote.column, cardId: remote.id };
}

/** The board's active cards on the server, by column. */
async function serverCards(board: number): Promise<{ stackId: number; card: DeckCard }[]> {
  return (await other.listStacks(board)).flatMap((s) => s.cards.map((card) => ({ stackId: s.id, card })));
}

const serverBoards = async (title = BOARD_TITLE): Promise<DeckBoard[]> => (await other.listBoards()).filter((b) => b.title === title);
const noConflicts = () => workspace.conflicts.getSnapshot().conflicts.length === 0;

let failed = false;

async function step(name: string, run: () => Promise<void>): Promise<void> {
  if (failed) return;
  try {
    await run();
    check(name, true);
  } catch (error) {
    failed = true;
    check(name, false, safeDetail(error));
  }
}

/** Server ids of the throwaway boards this run made, for the cleanup. */
const madeBoards = new Set<number>();

async function main() {
  await workspace.start();
  let boardId = '';
  let remote = 0;
  let columnA = '';
  let columnB = '';
  let tag = '';
  let cardId = '';
  try {
    await step('1. connect: only "Spike Test…" boards are pulled', async () => {
      await workspace.connect(adapter);
      await workspace.sync();
      const rows = boardRows();
      need(rows.every(([, row]) => isTestName(row.data.title)), 'a board outside the test scope was pulled');
      need(rows.every(([, row]) => row.sync?.backend === 'nextcloud'), 'a pulled board is not synced');
      const standing = findTestBoard(await other.listBoards());
      if (standing) need(rows.some(([id]) => remoteBoardOf(id) === standing.id), 'the standing test board was not pulled');
    });

    await step('2. create: the board, two columns and a tag reach the server', async () => {
      boardId = workspace.createBoard({ title: BOARD_TITLE, color: '0082c9' });
      const session = workspace.boardSession(boardId);
      columnA = session.createColumn(COLUMN_A);
      columnB = session.createColumn(COLUMN_B);
      tag = session.createLabel(TAG, '31cc7c');
      need(columnA && columnB && tag, 'the board did not take its columns and tag');
      await workspace.sync();
      const found = await serverBoards();
      for (const b of found) madeBoards.add(b.id);
      need(found.length === 1, `expected one board on the server, found ${found.length}`);
      remote = found[0].id;
      need(remoteBoardOf(boardId) === remote, 'the local board does not hold the server id');
      const stacks = (await other.listStacks(remote)).map((s) => [s.id, s.title] as const);
      need(stacks.length === 2 && stacks[0][1] === COLUMN_A && stacks[1][1] === COLUMN_B, 'the columns are not on the server in order');
      need(remoteColumnOf(columnA) === stacks[0][0] && remoteColumnOf(columnB) === stacks[1][0], 'the local columns do not hold the server ids');
      const labels = found[0].labels.filter((l) => l.title === TAG);
      need(labels.length === 1, `expected one tag on the server, found ${labels.length}`);
      need(remoteLabelOf(tag) === labels[0].id, 'the local tag does not hold the server id');
      need(noConflicts(), 'a conflict was recorded');
    });

    await step('3. card: a card with a due date and the tag reaches the server', async () => {
      const session = workspace.boardSession(boardId);
      cardId = session.createCard(columnA, CARD, { due: DUE });
      need(cardId, 'the card was not created');
      session.assignLabel(cardId, tag);
      await workspace.sync();
      const ref = cardRef(boardId, cardId);
      need(ref.stackId === remoteColumnOf(columnA), 'the card is not in the first column');
      const cards = (await serverCards(remote)).filter((c) => c.card.title === CARD);
      need(cards.length === 1 && cards[0].card.id === ref.cardId, `expected one card on the server, found ${cards.length}`);
      const card = await other.getCard(ref);
      need(sameDue(card.duedate, DUE), 'the due date is not on the server');
      need(card.labels.some((l) => l.id === remoteLabelOf(tag)), 'the tag is not on the server card');
      need(noConflicts(), 'a conflict was recorded');
    });

    await step('4. merge: a local rename and another client\'s description both land, no conflict', async () => {
      await writeCardFields(other, cardRef(boardId, cardId), { description: OTHER_DESCRIPTION });
      workspace.boardSession(boardId).updateCard(cardId, { title: RENAMED });
      await workspace.sync();
      const card = await other.getCard(cardRef(boardId, cardId));
      need(card.title === RENAMED, 'the rename is not on the server');
      need(card.description === OTHER_DESCRIPTION, 'the other client\'s description is not on the server');
      need(sameDue(card.duedate, DUE), 'the due date did not survive');
      const local = workspace.boardSession(boardId).card(cardId);
      need(local?.description === OTHER_DESCRIPTION, 'the description did not reach the device');
      need(noConflicts(), 'a conflict was recorded');
    });

    await step('5. clash: the same description edited on both sides keeps both, with the notice', async () => {
      const session = workspace.boardSession(boardId);
      await writeCardFields(other, cardRef(boardId, cardId), { description: CLOUD_DESCRIPTION });
      session.updateCard(cardId, { description: MINE_DESCRIPTION });
      await workspace.sync();
      const copy = copyTitle(RENAMED);
      const cards = await serverCards(remote);
      const original = cards.filter((c) => c.card.title === RENAMED);
      const copies = cards.filter((c) => c.card.title === copy);
      need(original.length === 1, `expected one original card, found ${original.length}`);
      need(copies.length === 1, `expected one copy, found ${copies.length}`);
      need(original[0].card.description === CLOUD_DESCRIPTION, 'the original does not have the cloud description');
      need(copies[0].card.description === MINE_DESCRIPTION, 'the copy does not have my description');
      need(copies[0].stackId === remoteColumnOf(columnA), 'the copy is not in the card\'s column');
      need(session.card(cardId)?.description === CLOUD_DESCRIPTION, 'the device original does not have the cloud description');
      need(session.getSnapshot().notice === copyNotice(RENAMED, copy), 'the board shows no copy notice');
      need(noConflicts(), 'a conflict was recorded');
    });

    await step('6. move: the card moves to the other column', async () => {
      workspace.boardSession(boardId).moveCardToColumnEnd(cardId, columnB);
      await workspace.sync();
      const ref = cardRef(boardId, cardId);
      need(ref.stackId === remoteColumnOf(columnB), 'the device does not hold the new column');
      const there = (await serverCards(remote)).filter((c) => c.card.id === ref.cardId);
      need(there.length === 1 && there[0].stackId === remoteColumnOf(columnB), 'the card is not in the other column on the server');
      need(noConflicts(), 'a conflict was recorded');
    });

    await step('7. comment: a comment is posted once', async () => {
      workspace.boardSession(boardId).writeComment(cardId, { kind: 'add', message: COMMENT });
      await workspace.sync();
      await workspace.sync();
      const posted = (await other.listComments(cardRef(boardId, cardId))).filter((c) => c.message === COMMENT);
      need(posted.length === 1, `expected one comment on the server, found ${posted.length}`);
      const local = workspace.boardSession(boardId).comments(cardId).map((c) => tables().comments.get(c.id));
      need(local.length === 1 && (local[0]?.sync as CommentSync | undefined)?.remote?.id === posted[0].id, 'the device comment does not hold the server id');
      need(noConflicts(), 'a conflict was recorded');
    });

    await step('8. delete: the board is gone from the server', async () => {
      await workspace.deleteBoard(boardId);
      await workspace.sync();
      const left = (await other.listBoards()).filter((b) => b.id === remote || b.title === BOARD_TITLE);
      need(left.length === 0, 'the board is still on the server');
      need(!tables().boards.has(boardId), 'the board is still on the device');
    });

    // The location change is its own part: it runs after a failure above too.
    failed = false;
    let relocateId = '';
    let relocateRemote = 0;
    let relocateCard = '';

    await step('9. relocate: a device board with a column, a card and a comment moves to Nextcloud; the server has them all', async () => {
      relocateId = workspace.store.transact((tx) => createBoard(tx, { title: RELOCATE_TITLE, color: '31cc7c' }));
      const session = workspace.boardSession(relocateId);
      const column = session.createColumn(RELOCATE_COLUMN);
      relocateCard = column && session.createCard(column, RELOCATE_CARD);
      need(relocateCard, 'the device board did not take its column and card');
      session.writeComment(relocateCard, { kind: 'add', message: RELOCATE_COMMENT });
      need(!tables().boards.get(relocateId)?.sync, 'the new board is not on the device');
      workspace.setLocation('board', relocateId, 'nextcloud');
      await workspace.sync();
      const found = await serverBoards(RELOCATE_TITLE);
      for (const b of found) madeBoards.add(b.id);
      need(found.length === 1, `expected one board on the server, found ${found.length}`);
      relocateRemote = found[0].id;
      need(remoteBoardOf(relocateId) === relocateRemote, 'the local board does not hold the server id');
      const stacks = await other.listStacks(relocateRemote);
      need(stacks.length === 1 && stacks[0].title === RELOCATE_COLUMN, 'the column is not on the server');
      need(remoteColumnOf(column) === stacks[0].id, 'the local column does not hold the server id');
      const ref = cardRef(relocateId, relocateCard);
      need(stacks[0].cards.length === 1 && stacks[0].cards[0].title === RELOCATE_CARD && stacks[0].cards[0].id === ref.cardId, 'the card is not on the server');
      const posted = (await other.listComments(ref)).filter((c) => c.message === RELOCATE_COMMENT);
      need(posted.length === 1, `expected one comment on the server, found ${posted.length}`);
      need(noConflicts(), 'a conflict was recorded');
    });

    await step('10. relocate: another client\'s edit merges, then the board moves to the device; gone from the server, kept here without sync', async () => {
      await writeCardFields(other, cardRef(relocateId, relocateCard), { description: RELOCATE_DESCRIPTION });
      workspace.setLocation('board', relocateId, null);
      await workspace.sync();
      const session = workspace.boardSession(relocateId);
      need(session.card(relocateCard)?.description === RELOCATE_DESCRIPTION, 'the other client\'s edit did not reach the device');
      need(session.comments(relocateCard).some((c) => c.message === RELOCATE_COMMENT), 'the comment is not kept on the device');
      const left = (await other.listBoards()).filter((b) => b.id === relocateRemote || b.title === RELOCATE_TITLE);
      need(left.length === 0, 'the board is still on the server');
      const row = tables().boards.get(relocateId);
      need(row && row.sync === undefined, 'the device board is gone or still synced');
      const t = tables();
      const contents = [
        ...[...t.columns.values()].filter((r) => r.data.boardId === relocateId),
        ...[...t.cards.values()].filter((r) => r.data.boardId === relocateId),
        ...[...t.comments.values()].filter((r) => r.data.cardId === relocateCard),
      ];
      need(contents.length === 3 && contents.every((r) => r.sync === undefined), 'the board\'s contents are not kept here without sync');
      need(noConflicts(), 'a conflict was recorded');
    });
  } finally {
    try {
      await workspace.disconnect();
      workspace.dispose();
    } finally {
      await cleanup();
    }
  }
}

/**
 * Deletes what this run left on the server: its throwaway boards (by id, and by their exact titles;
 * the guard deletes only boards this run created). Each delete is tried on its own.
 */
async function cleanup(): Promise<void> {
  const name = 'cleanup: the throwaway boards are gone from the server';
  const titles = [BOARD_TITLE, RELOCATE_TITLE];
  const errors: string[] = [];
  try {
    for (const title of titles) for (const b of await serverBoards(title)) madeBoards.add(b.id);
    const listed = new Set((await other.listBoards()).map((b) => b.id));
    for (const id of madeBoards) {
      if (!listed.has(id)) continue;
      try {
        await appDeck.deleteBoard(id);
      } catch (error) {
        errors.push(safeDetail(error));
      }
    }
    const left = (await other.listBoards()).filter((b) => madeBoards.has(b.id) || titles.includes(b.title));
    check(name, left.length === 0, errors[0] ?? (left.length ? `${left.length} boards left` : ''));
  } catch (error) {
    check(name, false, safeDetail(error));
  }
}

main()
  .catch((error) => check('run', false, safeDetail(error)))
  .finally(() => {
    const bad = results.filter((r) => !r.ok);
    console.log(`\n${results.length - bad.length}/${results.length} checks passed (run ${runId}).`);
    process.exitCode = bad.length ? 1 : 0;
  });
