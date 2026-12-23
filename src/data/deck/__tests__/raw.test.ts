import { toDeckDate } from '../dates';
import { buildCardPutBody, mapBoard, mapCard, mapComment, mapStacks, type RawCard, type RawStack } from '../raw';
import card from './fixtures/card.json';
import commentsPage from './fixtures/comments-page.json';
import stacks from './fixtures/stacks.json';

const fresh = card as unknown as RawCard;

describe('mapCard', () => {
  it('maps a 1.19.3 card: dates to the model format, labels de-duplicated, owner uid, ETag', () => {
    expect(mapCard(fresh)).toEqual({
      id: 501,
      title: 'Write the release notes',
      description: '## Notes\n\n- [ ] draft\n- [x] outline',
      stackId: 71,
      order: 4,
      duedate: '2026-03-01T09:00:00.000Z',
      done: '2026-03-02T08:15:00.000Z',
      archived: false,
      labels: [{ id: 193, title: 'Action needed', color: 'FF7A66' }],
      commentsCount: 2,
      lastModified: 1765843200,
      etag: '9b2d5c1f0e3a4b6c8d7e6f5a4b3c2d1e',
      ownerUid: 'alice',
    });
  });

  it('accepts the un-enriched shape of write responses (owner as uid, no labels) with fallbacks', () => {
    const raw = { ...fresh, owner: 'alice', labels: undefined, commentsCount: undefined, stackId: undefined };
    const mapped = mapCard(raw as unknown as RawCard, { stackId: 9, labels: [{ id: 1, title: 'L', color: 'FFFFFF' }], commentsCount: 3 });
    expect(mapped).toMatchObject({ ownerUid: 'alice', stackId: 9, labels: [{ id: 1 }], commentsCount: 3 });
  });
});

describe('mapStacks', () => {
  it('drops deleted stacks and archived cards, sorts stacks and cards by order then id', () => {
    const mapped = mapStacks(stacks as unknown as RawStack[]);
    expect(mapped.map((s) => s.title)).toEqual(['To do', 'Doing']);
    expect(mapped[0].cards).toEqual([]);
    expect(mapped[1].cards.map((c) => [c.title, c.order, c.description, c.stackId])).toEqual([
      ['First', -1, '', 72],
      ['Second', 2, '', 72],
    ]);
    expect(mapped[1].isDoneColumn).toBe(false);
  });
});

describe('mapBoard', () => {
  it('keeps labels as {id,title,color} and falls back when a write response has none', () => {
    const labels = [{ id: 3, title: 'Later', color: 'F1DB50', boardId: 1, cardId: null }];
    expect(mapBoard({ id: 1, title: 'B', color: 'ff0000', archived: false, labels })).toEqual({
      id: 1, title: 'B', color: 'ff0000', archived: false, labels: [{ id: 3, title: 'Later', color: 'F1DB50' }], canManage: true,
    });
    expect(mapBoard({ id: 1, title: 'B' }, [{ id: 4, title: 'X', color: '000000' }]).labels).toEqual([{ id: 4, title: 'X', color: '000000' }]);
  });

  it('canManage reads PERMISSION_MANAGE; only a board whose permissions omit it counts as manageable', () => {
    const perms = (PERMISSION_MANAGE?: boolean) => ({ PERMISSION_READ: true, PERMISSION_EDIT: true, PERMISSION_MANAGE });
    expect(mapBoard({ id: 1, title: 'B', permissions: perms(false) }).canManage).toBe(false);
    expect(mapBoard({ id: 1, title: 'B', permissions: perms(true) }).canManage).toBe(true);
    expect(mapBoard({ id: 1, title: 'B' }).canManage).toBe(true);
    expect(mapBoard({ id: 1, title: 'B', permissions: [] }).canManage).toBe(true);
    expect(mapBoard({ id: 1, title: 'B', permissions: { PERMISSION_READ: true } }).canManage).toBe(true);
  });
});

describe('mapComment', () => {
  it('maps the OCS comment shape and marks own comments when the user id is known', () => {
    const [reply, first] = commentsPage.ocs.data;
    expect(mapComment(first, 'alice')).toEqual({
      id: 6194, message: 'First', authorId: 'alice', authorDisplayName: 'Alice Example',
      created: '2026-12-15T22:50:57.000Z', isOwn: true,
    });
    expect(mapComment(reply, 'alice').isOwn).toBe(false);
    expect(mapComment(reply).isOwn).toBeUndefined();
  });
});

describe('buildCardPutBody (Deck 1.19.3 PUT wipes every omitted field, R3 A.4.3/E.3)', () => {
  const echoed = {
    title: 'Write the release notes',
    type: 'plain',
    owner: 'alice',
    description: '## Notes\n\n- [ ] draft\n- [x] outline',
    order: 4,
    duedate: '2026-03-01T09:00:00.000Z',
    startdate: '2026-02-27T07:00:00.000Z',
    done: '2026-03-02T08:15:00.000Z',
  };

  it('echoes every field of the fresh card for an empty patch (nothing is wiped)', () => {
    expect(buildCardPutBody(fresh, {})).toEqual(echoed);
  });

  it.each(['description', 'order', 'duedate', 'startdate', 'done', 'owner', 'type', 'title'] as const)(
    'a title edit still sends %s from the fresh card',
    (key) => {
      const body = buildCardPutBody(fresh, { title: 'New' });
      expect(body).toHaveProperty(key);
      expect(body[key]).toEqual(key === 'title' ? 'New' : echoed[key]);
    }
  );

  it('changes only the patched field', () => {
    expect(buildCardPutBody(fresh, { description: 'd' })).toEqual({ ...echoed, description: 'd' });
    expect(buildCardPutBody(fresh, { duedate: null })).toEqual({ ...echoed, duedate: null });
    expect(buildCardPutBody(fresh, { done: null })).toEqual({ ...echoed, done: null });
    expect(buildCardPutBody(fresh, { duedate: '2026-04-01' })).toEqual({ ...echoed, duedate: toDeckDate('2026-04-01') });
    expect(buildCardPutBody(fresh, { done: '2026-03-03T10:00:00+01:00' })).toEqual({ ...echoed, done: '2026-03-03T09:00:00.000Z' });
  });

  it('sends UTC with Z even when the server returned +00:00, and never sends archived', () => {
    const body = buildCardPutBody(fresh, {});
    for (const v of [body.duedate, body.startdate, body.done]) expect(v).toMatch(/Z$/);
    expect(body).not.toHaveProperty('archived');
  });

  it('sends empty values for a card that has none (still present as keys)', () => {
    const bare = { ...fresh, description: null, order: undefined, duedate: null, startdate: undefined, done: null, type: undefined };
    expect(buildCardPutBody(bare as unknown as RawCard, {})).toEqual({
      title: 'Write the release notes', type: 'plain', owner: 'alice', description: '', order: 0,
      duedate: null, startdate: null, done: null,
    });
  });
});
