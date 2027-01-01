import { act } from 'react';
import { createRoot } from 'test-renderer';

import { androidTree } from '../../../__tests__/helpers/androidTree';
import { createDemoAdapter } from '../../../data/backends/demo';
import { MemoryDeckServer } from '../../../data/deck/memoryServer';
import { copyText } from '../../../platform/clipboard';
import { withWorkspace } from '../../__tests__/helpers/withWorkspace';
import { CardDetailsSheet } from '../CardDetailsSheet';
import type { DescriptionEditorProps } from '../editor/DescriptionView';
import { ANNOUNCEMENT, launchPlan } from './helpers/launch';

/** The card's details sheet in Compose, over the real store. */

jest.mock('expo', () => jest.requireActual('../../../__tests__/helpers/androidTree').mockExpo());
jest.mock('../../../../modules/forgor-compose');
jest.mock('../../../platform/clipboard', () => ({ copyText: jest.fn() }));
const mockOpen = jest.fn();
jest.mock('../../../platform/openLinkNatively', () => ({ ...jest.requireActual('../../../platform/openLinkNatively'), openLinkNatively: (href: string) => mockOpen(href) }));
let mockRich: DescriptionEditorProps | undefined;
jest.mock('../editor/DescriptionEditor', () => ({
  DescriptionEditor: (props: DescriptionEditorProps) => {
    const { createElement, useEffect } = jest.requireActual('react');
    useEffect(() => {
      mockRich = props;
      return () => { mockRich = undefined; };
    });
    return createElement('RichText', props);
  },
}));
jest.mock('@expo/ui/jetpack-compose', () => jest.requireActual('../../../__tests__/helpers/androidTree').mockNativeTexts());

let root: ReturnType<typeof createRoot>;
let screen: ReturnType<typeof androidTree>;
let fx: Awaited<ReturnType<typeof launchPlan>>;
let writes: string[];
const onClose = jest.fn();

const render = (cardId: string | null) => act(async () => root.render(withWorkspace(fx.workspace,
  <CardDetailsSheet session={fx.session} cardId={cardId} onClose={onClose} meta={fx.meta} />)));

async function show(card: keyof Awaited<ReturnType<typeof launchPlan>>['cards'] = 'announcement', options: Parameters<typeof launchPlan>[0] = {},
  prepare?: () => void | Promise<void>) {
  fx = await launchPlan(options);
  await prepare?.();
  writes = [];
  for (const name of ['updateCard', 'assignLabel', 'unassignLabel', 'setDone', 'moveCardToColumnEnd', 'archiveCard', 'deleteCard'] as const) {
    const real = fx.session[name].bind(fx.session) as (...args: unknown[]) => unknown;
    jest.spyOn(fx.session, name).mockImplementation(((...args: unknown[]) => {
      writes.push(name);
      return real(...args);
    }) as never);
  }
  root = createRoot();
  screen = androidTree(root);
  await render(fx.cards[card]);
}
afterEach(async () => {
  await act(async () => root.unmount());
  fx.workspace.dispose();
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

const isOpen = () => screen.all('Sheet').length > 0;
const isAsking = () => screen.has('card-discard');
const textOf = (id: string) => screen.nativeText(id).value;
/** A key as the native field handles it: its text is new before JavaScript hears of it. */
const key = (id: string, text: string) => {
  screen.nativeText(id).value = text;
  screen.get(id).props.onValueChange({ nativeEvent: { text } });
};
const type = (id: string, text: string) => act(async () => key(id, text));
const focus = (id: string, value: boolean) => act(async () => screen.get(id).props.onFocusChanged({ nativeEvent: { value } }));
const tapOf = (id: string) => {
  const { onNativeClick, onButtonPressed } = screen.get(id).props;
  return () => (onNativeClick ?? onButtonPressed)({ nativeEvent: {} });
};
const change = (run: (tx: any) => void) => act(async () => { fx.workspace.store.transact(run); });
const card = (name: keyof typeof fx.cards = 'announcement') => fx.session.card(fx.cards[name]);
const setBoard = (patch: object) => change(tx => tx.put('boards', fx.board, { ...tx.get('boards', fx.board).data, ...patch }));
const messages = (name: keyof typeof fx.cards = 'announcement') => fx.session.comments(fx.cards[name]).map(c => c.message);
const addComment = (id: string, message: string, mine = false) => change(tx => tx.put('comments', id, {
  id, cardId: fx.cards.announcement, message, author: mine ? '' : 'Alex Example', createdAt: '2026-01-02T09:30:00.000Z', mine,
}));
const longPress = (id: string) => act(async () => (screen.modifier(id, 'combinedClickable')!.eventListener as (e: unknown) => void)({ event: 'longClick' }));
const spokenActions = (id: string) => (screen.modifier(id, 'spokenActions')?.labels ?? []) as string[];
const speak = (id: string, label: string) => act(async () => (screen.modifier(id, 'spokenActions')!.eventListener as (e: unknown) => void)({ label }));

describe('the draft', () => {
  test('nothing is written before Done, which writes the fields first and the column last', async () => {
    await show();
    await type('card-title', 'Write the announcement');
    await screen.press('card-column');
    await screen.press('card-column-' + fx.columns.doing);
    await screen.press('card-complete');
    await screen.press('card-labels-remove-Action needed');
    await act(async () => mockRich!.onPress!());
    await type('markdown-description', 'Short');
    expect(writes).toEqual([]);
    await screen.press('card-done');
    expect(writes).toEqual(['updateCard', 'updateCard', 'unassignLabel', 'setDone', 'moveCardToColumnEnd']);
    expect(card()).toMatchObject({ title: 'Write the announcement', description: 'Short', labelIds: [], columnId: fx.columns.doing });
    expect(isOpen()).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test('Done without a change writes nothing', async () => {
    await show();
    await act(async () => mockRich!.onPress!());
    await focus('markdown-description', true);
    await focus('markdown-description', false);
    await screen.press('card-done');
    expect(writes).toEqual([]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test('letters typed right before Done are saved, though nothing has been drawn since', async () => {
    await show('analytics');
    const done = tapOf('card-done');
    await act(async () => {
      key('card-title', 'Set up analytics tod');
      key('card-title', 'Set up analytics today');
      key('markdown-description', 'Ask Al');
      key('markdown-description', 'Ask Alex');
      done();
    });
    expect(card('analytics')).toMatchObject({ title: 'Set up analytics today', description: 'Ask Alex' });
  });

  test('a second tap on Done writes nothing more', async () => {
    await show();
    const done = tapOf('card-done');
    await act(async () => { key('card-title', 'Once'); done(); done(); });
    expect(writes).toEqual(['updateCard']);
  });

  test.each(['back', 'swipe', 'scrim', 'cancel'])('%s closes a sheet without changes and asks about changes', async how => {
    const leave = () => how === 'cancel' ? screen.press('card-cancel') : how === 'back' ? screen.back() : screen.leaveSheet(how as 'swipe');
    await show();
    await type('card-title', 'Changed');
    await leave();
    expect(isAsking()).toBe(true);
    await screen.press('card-keep');
    expect(isOpen()).toBe(true);
    await leave();
    await screen.press('card-discard');
    expect(isOpen()).toBe(false);
    await render(null);
    await render(fx.cards.pricing);
    await leave();
    expect(isOpen()).toBe(false);
    expect(writes).toEqual([]);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  test.each(['cancel', 'back'])('%s asks about letters that are not heard of yet', async how => {
    await show();
    screen.nativeText('card-title').value = 'Changed';
    await (how === 'cancel' ? screen.press('card-cancel') : screen.back());
    expect(isAsking()).toBe(true);
    await screen.press('card-keep');
    await screen.press('card-done');
    expect(card()!.title).toBe('Changed');
  });

  test('Return in the title becomes a space and ends editing', async () => {
    await show();
    await type('card-title', 'One\ntwo ');
    expect(textOf('card-title')).toBe('One two');
    expect(isOpen()).toBe(true);
    await screen.press('card-done');
    expect(card()!.title).toBe('One two');
  });

  test('a board with a done column has no circle', async () => {
    await show('announcement', { doneColumn: true });
    expect(screen.has('card-complete')).toBe(false);
    expect(screen.has('card-title')).toBe(true);
  });

  test('a new tag gets a colour first, then joins the draft', async () => {
    await show();
    await screen.type('card-labels-field', 'Urgent\n');
    expect(isOpen()).toBe(true);
    await screen.press('create-card-label');
    const created = fx.session.getSnapshot().labels.find(l => l.title === 'Urgent')!;
    expect(screen.has('card-labels-remove-Urgent')).toBe(true);
    expect(writes).toEqual([]);
    await screen.press('card-done');
    expect(card()!.labelIds).toEqual([fx.labels.action, created.id]);
    expect(await fx.meta.getRecentLabels()).toEqual(['Urgent']);
  });

  test('two known tags returned before anything is drawn', async () => {
    await show('analytics');
    await act(async () => screen.keyboard('card-labels-field').type('Later\nDesign\n'));
    await screen.press('card-done');
    expect(card('analytics')!.labelIds).toHaveLength(2);
  });

  test('Done that is heard before Return takes a known tag', async () => {
    await show('analytics');
    const field = screen.keyboard('card-labels-field');
    field.isStalled = true;
    field.type('Later\n');
    await screen.press('card-done');
    await act(async () => field.deliver());
    expect(card('analytics')!.labelIds).toHaveLength(1);
    expect(isOpen()).toBe(false);
  });

  test('Done adds a known tag that is left without Return', async () => {
    await show('analytics');
    await screen.type('card-labels-field', 'later');
    await screen.press('card-done');
    expect(card('analytics')!.labelIds).toHaveLength(1);
    expect(isOpen()).toBe(false);
  });

  test.each([false, true])('Done opens the New Tag page for a new one that is left (not heard of yet: %s), then saves all', async isStalled => {
    await show('analytics');
    await type('card-title', 'Changed');
    const field = screen.keyboard('card-labels-field');
    field.isStalled = isStalled;
    await act(async () => field.type('Later\nUrgent'));
    await screen.press('card-done');
    await act(async () => field.deliver());
    expect(textOf('new-label-title')).toBe('Urgent');
    expect(writes).toEqual([]);
    await screen.press('create-card-label');
    await screen.press('card-done');
    expect(isOpen()).toBe(false);
    expect(card('analytics')!.title).toBe('Changed');
    expect(fx.session.getSnapshot().labels.filter(l => card('analytics')!.labelIds.includes(l.id)).map(l => l.title).sort()).toEqual(['Later', 'Urgent']);
  });

  test.each(['cancel', 'back', 'swipe'])('%s asks about a tag that is left, and Discard drops it without a page', async how => {
    await show('analytics');
    await screen.type('card-labels-field', 'Urgent');
    await (how === 'cancel' ? screen.press('card-cancel') : how === 'back' ? screen.back() : screen.leaveSheet('swipe'));
    expect(isAsking()).toBe(true);
    await screen.press('card-discard');
    expect(isOpen()).toBe(false);
    expect(writes).toEqual([]);
  });

  test.each(['done', 'cancel'])('%s that is heard before Return stays for new tags, one page after another', async how => {
    await show('analytics');
    const field = screen.keyboard('card-labels-field');
    field.isStalled = true;
    field.type('Urgent\nSoon\n');
    await screen.press('card-' + how);
    await act(async () => field.deliver());
    expect(screen.all('Sheet')).toHaveLength(2);
    await screen.press('create-card-label');
    expect(screen.all('Sheet')).toHaveLength(2);
    await screen.press('create-card-label');
    expect(screen.all('Sheet')).toHaveLength(1);
    await screen.press('card-done');
    expect(isOpen()).toBe(false);
    expect(fx.session.getSnapshot().labels.filter(l => card('analytics')!.labelIds.includes(l.id)).map(l => l.title).sort()).toEqual(['Soon', 'Urgent']);
  });

  test.each(['swipe', 'scrim', 'back', 'cancel'])('leaving the first of two New Tag pages by %s shows the second', async how => {
    const leave = () => how === 'cancel' ? screen.press('cancel-new-label') : how === 'back' ? screen.back() : screen.leaveSheet(how as 'swipe');
    await show('analytics');
    await act(async () => screen.keyboard('card-labels-field').type('Urgent\nSoon\n'));
    expect(textOf('new-label-title')).toBe('Urgent');
    await leave();
    expect(textOf('new-label-title')).toBe('Soon');
    await leave();
    expect(screen.has('new-label-title')).toBe(false);
    expect(isOpen()).toBe(true);
  });

  test.each(['cancel-new-label', 'create-card-label'])('a second tap on %s while the page slides away is not for the next new tag', async id => {
    await show('analytics');
    await act(async () => screen.keyboard('card-labels-field').type('Urgent\nSoon\nLast\n'));
    for (const name of ['Urgent', 'Soon', 'Last']) {
      expect(textOf('new-label-title')).toBe(name);
      const tap = tapOf(id);
      await act(async () => { tap(); tap(); });
    }
    expect(screen.has('new-label-title')).toBe(false);
    await screen.press('card-done');
    expect(isOpen()).toBe(false);
    expect(card('analytics')!.labelIds).toHaveLength(id === 'create-card-label' ? 3 : 0);
  });

  test('Discard closes the sheet though a new tag was heard of after the question', async () => {
    await show('analytics');
    await type('card-title', 'Changed');
    const field = screen.keyboard('card-labels-field');
    field.isStalled = true;
    field.type('Urgent\n');
    await screen.press('card-cancel');
    expect(isAsking()).toBe(true);
    await act(async () => field.deliver());
    await screen.press('card-discard');
    expect(isAsking()).toBe(false);
    expect(isOpen()).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(writes).toEqual([]);
  });

  test('Back in a clean New Tag page returns to the card', async () => {
    await show();
    await screen.type('card-labels-field', 'Urgent\n');
    expect(screen.all('Sheet')).toHaveLength(2);
    await screen.back();
    expect(screen.all('Sheet')).toHaveLength(1);
    expect(screen.has('card-title')).toBe(true);
  });
});

describe('a sync while the sheet is open', () => {
  test('writes only what the user changed', async () => {
    await show();
    await change(tx => tx.put('cards', fx.cards.announcement, { ...tx.get('cards', fx.cards.announcement).data, title: 'From elsewhere' }));
    await screen.press('card-column');
    await screen.press('card-column-' + fx.columns.done);
    await screen.press('card-done');
    expect(writes).toEqual(['moveCardToColumnEnd']);
    expect(card()!.title).toBe('From elsewhere');
  });

  // The two that follow are the same on iOS.
  test('that deletes the chosen column leaves the card where it is', async () => {
    await show();
    await screen.press('card-column');
    await screen.press('card-column-' + fx.columns.doing);
    await change(tx => {
      for (const { id } of fx.session.getSnapshot().columns.find(c => c.id === fx.columns.doing)!.cards) tx.remove('cards', id);
      tx.remove('columns', fx.columns.doing);
    });
    expect(screen.texts('card-column')).toEqual(['Column', 'Choose']);
    await screen.press('card-done');
    expect(card()!.columnId).toBe(fx.columns.todo);
    expect(isOpen()).toBe(false);
  });

  test('that archives the card keeps the sheet, and Done saves to the archived card', async () => {
    await show('announcement', { synced: true });
    await type('card-title', 'Changed');
    await change(tx => tx.put('cards', fx.cards.announcement, { ...tx.get('cards', fx.cards.announcement).data, archived: true }));
    // The card is still there, so the sheet stays and Done writes to it, archived or not.
    expect(textOf('card-title')).toBe('Changed');
    await screen.press('card-done');
    expect(writes).toEqual(['updateCard']);
    expect(card()).toMatchObject({ title: 'Changed', archived: true });
    expect(isOpen()).toBe(false);
  });

  test('that deletes the card leaves a way out, and the unsent comment to copy', async () => {
    await show();
    await type('add-comment-field', 'half a thought');
    await type('card-title', 'Changed');
    await change(tx => tx.remove('cards', fx.cards.announcement));
    expect(screen.texts()).toContain('This card is no longer on the board.');
    expect(screen.texts()).toContain('half a thought');
    expect(screen.isEnabled('card-done')).toBe(false);
    await screen.press('copy-unsent-comment');
    expect(copyText).toHaveBeenCalledWith('half a thought');
    await screen.press('card-close');
    expect(isOpen()).toBe(false);
    expect(isAsking()).toBe(false);
    expect(writes).toEqual([]);
  });

  test('a new comment leaves the composer where it is, so that it keeps the keyboard', async () => {
    await show();
    const place = () => {
      const composer = screen.all('ColumnView').find(c => c.children.some(child => typeof child !== 'string' && child.props.modifiers?.some?.((m: any) => m.testID === 'comment-composer')))!;
      return composer.children.findIndex(child => typeof child !== 'string' && child.props.modifiers?.some?.((m: any) => m.testID === 'comment-composer'));
    };
    const before = place();
    await addComment('new', 'Another one');
    expect(screen.texts()).toContain('Another one');
    expect(place()).toBe(before);
  });
});

describe('several cards', () => {
  test('one after another show their own text, comments and tags', async () => {
    await show();
    await type('card-title', 'Changed');
    await type('add-comment-field', 'for the announcement');
    await render(fx.cards.pricing);
    expect(textOf('card-title')).toBe('Review the pricing page');
    expect(mockRich!.markdown).toBe(card('pricing')!.description);
    expect(textOf('add-comment-field')).toBe('');
    expect(screen.texts()).toContain('No comments yet');
    expect(screen.texts()).not.toContain('Can we mention the new sync?');
    expect(screen.has('card-labels-remove-Action needed')).toBe(false);
    expect(screen.has('card-labels-remove-Design')).toBe(true);
    await screen.press('card-done');
    expect(writes).toEqual([]);
    // The draft of the comment is kept on the device.
    await render(fx.cards.announcement);
    expect(textOf('add-comment-field')).toBe('for the announcement');
    expect(mockRich!.markdown).toBe(ANNOUNCEMENT);
  });

  test('without a card there is no sheet', async () => {
    await show();
    await render(null);
    expect(isOpen()).toBe(false);
  });
});

describe('the description', () => {
  test('shows as rich text; a tap edits the Markdown until the field is left', async () => {
    await show();
    expect(mockRich).toMatchObject({ markdown: ANNOUNCEMENT, testID: 'card-description-edit' });
    await act(async () => mockRich!.onPress!());
    expect(mockRich).toBeUndefined();
    expect(textOf('markdown-description')).toBe(ANNOUNCEMENT);
    expect(screen.get('markdown-description').props).toMatchObject({ autoFocus: true, keyboardOptions: { capitalization: 'none', autoCorrectEnabled: false } });
    // Compose says that a new field is not focused before it is.
    await focus('markdown-description', false);
    expect(mockRich).toBeUndefined();
    await focus('markdown-description', true);
    await type('markdown-description', '# New\n\ntext');
    await focus('markdown-description', false);
    expect(mockRich!.markdown).toBe('# New\n\ntext');
    expect(writes).toEqual([]);
  });

  test('ends its editing at a tap elsewhere in the sheet, and only it', async () => {
    await show('analytics');
    expect(screen.modifier('markdown-description', 'endEditingOnTapOutside')).toBeDefined();
    for (const id of ['card-title', 'card-labels-field', 'add-comment-field']) expect(screen.modifier(id, 'endEditingOnTapOutside')).toBeUndefined();
  });

  test('left before its last letters were heard, it shows them', async () => {
    await show();
    await act(async () => mockRich!.onPress!());
    await focus('markdown-description', true);
    await act(async () => {
      screen.nativeText('markdown-description').value = 'The **last** word';
      screen.get('markdown-description').props.onFocusChanged({ nativeEvent: { value: false } });
    });
    expect(mockRich!.markdown).toBe('The **last** word');
    await screen.press('card-done');
    expect(card()!.description).toBe('The **last** word');
  });

  test('is one element for TalkBack, which finds nothing in a WebView here', async () => {
    const source = '## Goal\n\nTell **everyone**, see [Tips](https://example.com/tips), [Tips](https://example.org) or [this](/f/12) [that](javascript:void)';
    await show('analytics', {}, () => fx.session.updateCard(fx.cards.analytics, { description: source }));
    expect(screen.spoken('card-description')).toMatch(/^Goal\s+Tell everyone, see Tips, Tips or this that$/);
    expect(screen.modifier('card-description', 'spoken')).toMatchObject({ button: true });
    // What is below it stays silent.
    expect(screen.modifier('card-description', 'unspoken')).toBeDefined();
    const links = screen.modifier('card-description', 'spokenActions') as unknown as { labels: string[]; eventListener(event: object): void };
    expect(links.labels).toEqual(['Open Tips, example.com', 'Open Tips, example.org']);
    links.eventListener({ label: 'Open Tips, example.org' });
    expect(mockOpen).toHaveBeenCalledWith('https://example.org');
    await screen.press('card-description');
    expect(textOf('markdown-description')).toBe(source);
    await focus('markdown-description', true);
    expect(screen.has('card-description')).toBe(false);
  });

  test('an empty one is the field, which stays while it is typed in', async () => {
    await show('analytics');
    const { autoFocus } = screen.get('markdown-description').props;
    expect(autoFocus).toBeFalsy();
    const id = screen.get('markdown-description').props.value;
    await focus('markdown-description', false);
    await focus('markdown-description', true);
    await type('markdown-description', 'a');
    expect(screen.get('markdown-description').props.value).toBe(id);
  });

  test('one with trailing spaces and CRLF is written only after an edit', async () => {
    const source = 'One  \r\nTwo\r\n\r\n  ';
    await show('analytics', {}, () => fx.session.updateCard(fx.cards.analytics, { description: source }));
    await act(async () => mockRich!.onPress!());
    await focus('markdown-description', true);
    await type('markdown-description', source);
    await focus('markdown-description', false);
    await screen.press('card-done');
    expect(writes).toEqual([]);
  });
});

describe('comments', () => {
  test('Send posts at once and empties the field', async () => {
    await show();
    expect(screen.isEnabled('send-comment')).toBe(false);
    await type('add-comment-field', ' Looks good ');
    await screen.press('send-comment');
    expect(messages()).toHaveLength(3);
    expect(messages()).toContain('Looks good');
    expect(textOf('add-comment-field')).toBe('');
    expect(isOpen()).toBe(true);
    // Not part of the draft.
    await screen.press('card-cancel');
    expect(isAsking()).toBe(false);
    expect(messages()).toHaveLength(3);
  });

  test('a fast second tap on Send posts nothing more', async () => {
    await show('pricing');
    await type('add-comment-field', 'Once');
    const send = tapOf('send-comment');
    await act(async () => { send(); send(); });
    await act(async () => send());
    expect(messages('pricing')).toEqual(['Once']);
  });

  test('Send takes the letters JavaScript has not heard of yet', async () => {
    await show('pricing');
    await type('add-comment-field', 'Loo');
    screen.nativeText('add-comment-field').value = 'Looks';
    await screen.press('send-comment');
    expect(messages('pricing')).toEqual(['Looks']);
  });

  test('Done saves the last letters even if it is heard before them', async () => {
    await show('pricing');
    await type('card-title', 'Pricing pa');
    screen.nativeText('card-title').value = 'Pricing page';
    const late = screen.get('card-title').props.onValueChange;
    await screen.press('card-done');
    expect(card('pricing')?.title).toBe('Pricing page');
    await act(async () => late({ nativeEvent: { text: 'Pricing page' } }));
    expect(card('pricing')?.title).toBe('Pricing page');
  });

  test('what cannot be posted stays in the field', async () => {
    await show('pricing');
    await type('add-comment-field', 'Keep me');
    const send = tapOf('send-comment');
    await setBoard({ canEdit: false });
    await act(async () => send());
    expect(messages('pricing')).toEqual([]);
    expect(textOf('add-comment-field')).toBe('Keep me');
    expect(screen.get('add-comment-field').props.enabled).toBe(false);
    expect(screen.isEnabled('send-comment')).toBe(false);
  });

  test('only my own offer Edit and Delete: from a long press and to TalkBack', async () => {
    await show();
    expect(screen.modifier('comment-alex', 'combinedClickable')).toBeUndefined();
    expect(spokenActions('comment-alex')).toEqual([]);
    expect(screen.has('edit-comment-alex')).toBe(false);
    expect(spokenActions('comment-mine')).toEqual(['Edit comment', 'Delete comment']);
    await longPress('comment-mine');
    await screen.press('edit-comment-mine');
    expect(textOf('edit-comment-field')).toBe('Yes, it is in the outline now.');
    await type('edit-comment-field', 'Yes.');
    await screen.press('save-comment');
    expect(messages()).toEqual(['Can we mention the new sync?', 'Yes.']);
    expect(screen.has('edit-comment-field')).toBe(false);
    await longPress('comment-mine');
    await screen.press('delete-comment-mine');
    expect(messages()).toEqual(['Can we mention the new sync?']);
  });

  test('the TalkBack actions do the same', async () => {
    await show();
    await speak('comment-mine', 'Edit comment');
    await screen.press('cancel-comment');
    expect(messages()).toHaveLength(2);
    await speak('comment-mine', 'Delete comment');
    expect(messages()).toHaveLength(1);
  });

  test('while one is edited the others are only deleted', async () => {
    await show();
    await addComment('more', 'More', true);
    await speak('comment-mine', 'Edit comment');
    expect(spokenActions('comment-more')).toEqual(['Delete comment']);
    await longPress('comment-more');
    expect(screen.isEnabled('edit-comment-more')).toBe(false);
    expect(screen.isEnabled('delete-comment-more')).toBe(true);
  });

  test('the text typed into a comment that a sync deletes can be copied', async () => {
    await show();
    await speak('comment-mine', 'Edit comment');
    await type('edit-comment-field', 'Too late');
    await change(tx => tx.remove('comments', 'mine'));
    expect(screen.texts()).toContain('Too late');
    await screen.press('copy-comment-mine');
    expect(copyText).toHaveBeenCalledWith('Too late');
    await screen.press('dismiss-comment-mine');
    expect(screen.texts()).not.toContain('Too late');
  });

  test('a board that cannot store comments has no section', async () => {
    const adapter = createDemoAdapter({ deck: new MemoryDeckServer() });
    const boards = adapter.boards!;
    await show('announcement', {}, async () => {
      await fx.workspace.connect({ ...adapter, boards: { ...boards, supports: { ...boards.supports, comments: false } } });
      fx.workspace.setLocation('board', fx.board, 'demo');
    });
    expect(screen.has('add-comment-field')).toBe(false);
    expect(screen.texts()).not.toContain('Comments');
    expect(screen.has('card-column')).toBe(true);
    await act(async () => fx.workspace.disconnect());
    expect(screen.has('add-comment-field')).toBe(true);
  });

  test('they are watched while the sheet is open', async () => {
    const release = jest.fn();
    await show('announcement', {}, () => { jest.spyOn(fx.workspace, 'watchComments').mockImplementation(() => release); });
    expect(fx.workspace.watchComments).toHaveBeenCalledWith(fx.cards.announcement);
    await screen.press('card-done');
    expect(release).toHaveBeenCalledTimes(1);
  });
});

describe('Archive and Delete', () => {
  test.each([['archive', 'archiveCard'], ['delete', 'deleteCard']])('%s asks, acts at once and closes without the draft', async (action, write) => {
    await show('announcement', { synced: true });
    await type('card-title', 'Changed');
    await screen.press(action + '-card');
    expect(writes).toEqual([]);
    await screen.press('cancel-remove-card');
    expect(isOpen()).toBe(true);
    await screen.press(action + '-card');
    await screen.press('confirm-remove-card');
    expect(writes).toEqual([write]);
    expect(isOpen()).toBe(false);
    expect(screen.has('confirm-remove-card')).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
    if (action === 'archive') expect(card()).toMatchObject({ archived: true, title: 'Draft the announcement' });
    else expect(card()).toBeUndefined();
  });

  test('a board kept on the device has no Archive', async () => {
    await show();
    expect(screen.has('archive-card')).toBe(false);
    expect(screen.has('delete-card')).toBe(true);
  });
});

test('TalkBack reads nothing twice, my own comments neither', async () => {
  await show();
  expect(screen.texts()).toContain('You');
  expect(screen.saidTwice()).toEqual([]);
  expect(screen.saidNowhere()).toEqual([]);
});
