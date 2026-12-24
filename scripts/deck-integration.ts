/**
 * Manual integration run of the Deck data layer against the real Deck board titled exactly
 * "Spike Test" (never any other board; this script never creates, renames or deletes boards):
 * columns, cards, every editable field (checking that description, due, start and done survive
 * edits of other fields), labels, moves and reorders, the board controller, comments, the
 * upcoming-cards overview (and its fallback), archive and delete. Everything it creates is named
 * "Spike Test <run id> ..." and is deleted again at the end, also on failure (Deck keeps deleted
 * columns and cards as soft-deleted rows until its cron job purges them).
 * All writes go through scripts/lib/deckScope.ts, which refuses anything outside that board.
 *
 *   npm run nc:deck-integration
 */
import { redact } from '../src/data/account';
import {
  createDeckClient,
  DeckBoardController,
  DeckDueItemsSource,
  httpTransport,
  toDeckDate,
  writeCardFields,
  type CardRef,
  type DeckCard,
  type DeckStack,
} from '../src/data/deck';
import { buildCardPutBody, type RawCard } from '../src/data/deck/raw';
import { loadAccount } from './lib/localConfig';
import { trackDeckRun } from './lib/deckCleanup';
import { assertTestCard, findTestBoard, testScopedDeck } from './lib/deckScope';

const account = loadAccount();
const client = createDeckClient(account);
const raw = httpTransport(account);
const runId = Date.now().toString(36);
const prefix = `Spike Test ${runId}`;
const results: { step: string; ok: boolean; detail: string }[] = [];

function check(step: string, ok: boolean, detail = '') {
  results.push({ step, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${step}${detail ? `  (${detail})` : ''}`);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const pad = (n: number) => String(n).padStart(2, '0');
const localDay = (offset: number) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

async function main() {
  const board = findTestBoard(await client.listBoards());
  if (!board) throw new Error('There is no Deck board titled "Spike Test" (this script never creates boards)');
  const B = board.id;
  const { deck, refOf, cleanup } = trackDeckRun(testScopedDeck(client), B);
  const rawCard = async (ref: CardRef) =>
    (await raw({ api: 'rest', method: 'GET', path: `/boards/${ref.boardId}/stacks/${ref.stackId}/cards/${ref.cardId}` })) as RawCard;
  const ours = (stacks: DeckStack[]) => stacks.filter((s) => s.title.startsWith(prefix));
  const titles = (stack: DeckStack | undefined) => (stack?.cards ?? []).map((c) => c.title.slice(prefix.length + 1)).join(' ');
  const stackById = async (id: number) => (await client.listStacks(B)).find((s) => s.id === id);

  try {
    // 1. columns
    const before = await client.listStacks(B);
    const base = before.length ? Math.max(...before.map((s) => s.order)) + 1 : 0;
    const sA = await deck.createStack(B, `${prefix} A`, base);
    const sB = await deck.createStack(B, `${prefix} B`, base + 1);
    check('stacks: two columns created, in order', ours(await client.listStacks(B)).map((s) => s.id).join() === `${sA.id},${sB.id}`);
    const renamed = await deck.updateStack(B, sB.id, { title: `${prefix} B2` });
    check('stacks: rename keeps the order', renamed.title === `${prefix} B2` && renamed.order === base + 1, `order ${renamed.order}`);
    const moved = await deck.updateStack(B, sB.id, { order: base - 1 });
    check('stacks: reorder keeps the title', moved.title === `${prefix} B2` && moved.order === base - 1);
    await deck.updateStack(B, sB.id, { order: base + 1 });

    // 2. cards
    const description = '# Heading\n\n- [ ] open task\n- [x] done task\n\n[a link](https://example.com/x)\n\n| a | b |\n|---|---|\n| 1 | 2 |\n';
    const c1 = await deck.createCard(B, sA.id, { title: `${prefix} c1`, order: 0, description, duedate: '2026-12-24' });
    const c2 = await deck.createCard(B, sA.id, { title: `${prefix} c2`, order: 1 });
    const c3 = await deck.createCard(B, sA.id, { title: `${prefix} c3`, order: 2 });
    let r1 = await refOf(c1.id);
    let got = await deck.getCard(r1);
    check('create: description stored byte-exact', got.description === description);
    check('create: date-only due reads back as the same day', got.duedate === '2026-12-24', String(got.duedate));
    const stored = (await rawCard(r1)).duedate;
    check('create: date-only due stored as local 23:59 in UTC', !!stored && new Date(stored).toISOString() === toDeckDate('2026-12-24'));
    check('create: stack order c1 c2 c3', titles(await stackById(sA.id)) === 'c1 c2 c3');

    // 3. each field; the others must survive (Deck 1.19.3 wipes omitted fields)
    await assertTestCard(client, r1);
    const fresh = await rawCard(r1);
    const putRes = (await raw({
      api: 'rest', method: 'PUT', path: `/boards/${B}/stacks/${r1.stackId}/cards/${r1.cardId}`,
      body: { ...buildCardPutBody(fresh, {}), startdate: '2026-12-01T08:00:00Z' },
    })) as RawCard;
    console.log(`INFO  card PUT response: owner is ${typeof putRes.owner}, labels ${Array.isArray(putRes.labels) ? 'present' : 'absent'}`);
    const survived = async (step: string, expect: Partial<DeckCard>, startdate = true) => {
      const card = await deck.getCard(r1);
      const rc = await rawCard(r1);
      const wrong = Object.entries(expect).filter(([k, v]) => JSON.stringify(card[k as keyof DeckCard]) !== JSON.stringify(v)).map(([k]) => k);
      if (startdate && rc.startdate?.slice(0, 19) !== '2026-12-01T08:00:00') wrong.push('startdate');
      check(step, wrong.length === 0, wrong.length ? `wrong: ${wrong.join(', ')}` : '');
    };
    await writeCardFields(deck, r1, { title: `${prefix} c1 edited` });
    await survived('edit title: description, due, start date, order survive', {
      title: `${prefix} c1 edited`, description, duedate: '2026-12-24', order: 0, done: null,
    });
    const doneCard = await deck.setDone(r1, true);
    check('done: set as a timestamp', !!doneCard.done && Math.abs(Date.parse(doneCard.done) - Date.now()) < 10 * 60_000, String(doneCard.done));
    await writeCardFields(deck, r1, { description: `${description}\nmore` });
    await survived('edit description: done, due, title survive', {
      description: `${description}\nmore`, duedate: '2026-12-24', done: doneCard.done, title: `${prefix} c1 edited`,
    });
    await writeCardFields(deck, r1, { duedate: '2026-12-24T09:30:00.000Z' });
    await survived('edit timed due: round-trips; done, description survive', {
      duedate: '2026-12-24T09:30:00.000Z', done: doneCard.done, description: `${description}\nmore`,
    });
    const stillDone = await deck.setDone(r1, true);
    check('done: completing again keeps the first timestamp', stillDone.done === doneCard.done);
    await writeCardFields(deck, r1, { duedate: null });
    await survived('clear due: done and description survive', { duedate: null, done: doneCard.done, description: `${description}\nmore` });
    await deck.setDone(r1, false);
    await survived('undone: due, description survive', { done: null, description: `${description}\nmore` });

    // a write sets only the fields it is given: another client's change to the others survives
    await writeCardFields(deck, r1, { title: `${prefix} c1 elsewhere` }); // stands in for the web UI
    const written = await writeCardFields(deck, r1, { description: 'mine' });
    check('write: the given field is written', written.description === 'mine');
    check('write: the other change is kept', written.title === `${prefix} c1 elsewhere`);

    // 4. labels
    const label = await deck.createLabel(B, { title: `${prefix} L`, color: '#34c759' });
    check('labels: created with a normalised colour', label.color === '34C759', label.color);
    // The board controller reads one board (its tags included) instead of listing every board.
    const one = await deck.getBoard(B);
    check('board: one board reads with its tags', one.id === B && one.labels.some((l) => l.id === label.id));
    const beforeLabel = await deck.getCard(r1);
    await sleep(1100);
    await deck.assignLabel(r1, label.id);
    await deck.assignLabel(r1, label.id);
    const rawLabels = (await rawCard(r1)).labels ?? [];
    check('labels: assigned once even when asked twice', rawLabels.filter((l) => l.id === label.id).length === 1, `${rawLabels.length} on card`);
    const afterLabel = await deck.getCard(r1);
    console.log(`INFO  assigning a label ${afterLabel.lastModified !== beforeLabel.lastModified ? 'bumps' : 'does not bump'} the card version`);
    const relabel = await deck.updateLabel(B, label.id, { title: `${prefix} L2` });
    check('labels: rename keeps the colour', relabel.title === `${prefix} L2` && relabel.color === '34C759');
    await deck.removeLabel(r1, label.id);
    check('labels: removed', !(await deck.getCard(r1)).labels.some((l) => l.id === label.id));

    // 5. moves
    await deck.moveCard(await refOf(c3.id), { stackId: sA.id, order: 0 });
    check('move: reorder within a column', titles(await stackById(sA.id)) === 'c3 c1 elsewhere c2', titles(await stackById(sA.id)));
    r1 = await refOf(c1.id);
    await deck.moveCard(r1, { stackId: sB.id, order: 0 });
    r1 = await refOf(c1.id);
    check('move: to another column (OCS reorder)', r1.stackId === sB.id && titles(await stackById(sA.id)) === 'c3 c2');
    // The REST fallback route, with the destination in the URL (E.4).
    const r2 = await refOf(c2.id);
    await assertTestCard(client, r2, sB.id);
    await raw({ api: 'rest', method: 'PUT', path: `/boards/${B}/stacks/${sB.id}/cards/${c2.id}/reorder`, body: { order: 1, stackId: sB.id } });
    check('move: REST fallback route moves to the URL column', titles(await stackById(sB.id)) === 'c1 elsewhere c2', titles(await stackById(sB.id)));
    const values = (await stackById(sB.id))!.cards.map((c) => c.order).join();
    check('move: target column renumbered from 0', values === '0,1', values);
    // back to A for the controller part
    await deck.moveCard(await refOf(c2.id), { stackId: sA.id, order: 1 });

    // 6. the board controller (what the app runs)
    const ctl = new DeckBoardController(deck, board);
    await ctl.refresh();
    const temp = ctl.createCard(sA.id, `${prefix} ctl`, { description: 'from the controller', duedate: localDay(1) });
    ctl.updateCard(temp, { title: `${prefix} ctl edited` });
    ctl.setDone(temp, true);
    ctl.assignLabel(temp, label.id);
    ctl.moveCardToStackEnd(c3.id, sB.id);
    ctl.moveCard(c1.id, sB.id, 0);
    ctl.renameStack(sA.id, `${prefix} A2`);
    await ctl.flush();
    const ctlId = ctl.resolveId(temp);
    const snap = ctl.getSnapshot();
    check('controller: no pending writes and no notice', snap.pending === 0 && !snap.notice, snap.notice ?? '');
    const serverShape = ours(await client.listStacks(B)).map((s) => `${s.title}: ${s.cards.map((c) => `${c.title}@${c.order}`).join(',')}`).join(' | ');
    const ctlShape = ours(snap.stacks).map((s) => `${s.title}: ${s.cards.map((c) => `${c.title}@${c.order}`).join(',')}`).join(' | ');
    check('controller: snapshot equals the server', ctlShape === serverShape);
    const ctlCard = await deck.getCard(await refOf(ctlId));
    check('controller: created card has its edits, done, label and due',
      ctlCard.title === `${prefix} ctl edited` && !!ctlCard.done && ctlCard.labels.some((l) => l.id === label.id) &&
      ctlCard.duedate === localDay(1) && ctlCard.description === 'from the controller');
    check('controller: moves and rename landed',
      titles(await stackById(sB.id)) === 'c1 elsewhere c3' && (await stackById(sA.id))?.title === `${prefix} A2`,
      titles(await stackById(sB.id)));

    // 7. comments
    const rc2 = await refOf(c2.id);
    const first = await deck.createComment(rc2, 'first');
    const second = await deck.createComment(rc2, 'second with **Markdown**');
    let comments = await deck.listComments(rc2);
    check('comments: listed newest first, own', comments.map((c) => c.id).join() === `${second.id},${first.id}` && comments.every((c) => c.isOwn));
    const edited = await deck.updateComment(rc2, first.id, 'first, edited');
    check('comments: edited', edited.message === 'first, edited' && edited.created === first.created);
    check('comments: counted on the card', (await deck.getCard(rc2)).commentsCount === 2);
    await deck.deleteComment(rc2, first.id);
    await deck.deleteComment(rc2, second.id);
    comments = await deck.listComments(rc2);
    check('comments: deleted', comments.length === 0 && (await deck.getCard(rc2)).commentsCount === 0);

    // 8. Today / Scheduled
    await writeCardFields(deck, rc2, { duedate: localDay(1) });
    const upcoming = await client.listOverviewCards();
    const hit = upcoming.find((c) => c.id === c2.id);
    check('upcoming: overview lists the card with board and day', !!hit && hit.boardId === B && hit.duedate === localDay(1));
    check('upcoming: done cards are left out', !upcoming.some((c) => c.id === ctlId));
    const items = await new DeckDueItemsSource(client).listDueItems();
    check('upcoming: due items include it', items.some((i) => i.cardId === c2.id && i.kind === 'deckCard' && i.due === localDay(1)));
    const fallback = await client.listUpcomingCardsViaBoards();
    check('upcoming: the N+1 fallback lists it too', fallback.some((c) => c.id === c2.id && c.duedate === localDay(1)));

    // 9. archive
    await deck.setArchived(rc2, true);
    check('archive: gone from the column', !(await stackById(sA.id))?.cards.some((c) => c.id === c2.id));
    check('archive: card reads back archived', (await deck.getCard(rc2)).archived);
    await deck.setArchived(rc2, false);
    check('unarchive: back in the column', !!(await stackById(sA.id))?.cards.some((c) => c.id === c2.id));

    // 10. delete
    const rc3 = await refOf(c3.id);
    await deck.deleteCard(rc3);
    check('delete: card gone', !(await client.listStacks(B)).some((s) => s.cards.some((c) => c.id === c3.id)));
  } finally {
    for (const { kind, error } of await cleanup()) {
      check(`cleanup: ${kind}`, false, redact(String(error), account));
    }
    const left = await client.listStacks(B);
    const boardAfter = findTestBoard(await client.listBoards());
    check('cleanup: no column, card or label of this run is left',
      !left.some((s) => s.title.startsWith(prefix) || s.cards.some((c) => c.title.startsWith(prefix))) &&
      !(boardAfter?.labels ?? []).some((l) => l.title.startsWith(prefix)));
  }
}

main()
  .catch((err) => check('run', false, redact(err instanceof Error ? err.message : String(err), account)))
  .finally(() => {
    const failed = results.filter((r) => !r.ok);
    console.log(`\n${results.length - failed.length}/${results.length} checks passed (run ${runId}).`);
    process.exitCode = failed.length ? 1 : 0;
  });
