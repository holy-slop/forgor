import { act, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'test-renderer';

import { cardDraftOf, cardWrites } from '../../../data/deck/cardDraft';
import { DeckBoardController, MemoryDeckServer, MemoryDeckStore } from '../../../data/deck';
import { CommentField, Comments, useDiscussion } from '../CardComments';
import { CardDescriptionField } from '../CardDescriptionField';
import { CardScreenDescription } from '../CardScreen';

const mockActions = new Map<string, () => void>();
const mockText = jest.fn();
const mockField = jest.fn();
const mockProgress = jest.fn(() => null);
const mockBlur = jest.fn(async () => {});
const mockEditor = jest.fn();
const mockMarkdown = jest.fn();

jest.mock('../../../ui/theme', () => ({ rowChrome: () => [] }));
jest.mock('@expo/ui/swift-ui/modifiers', () => new Proxy({}, { get: (_, key) => (value: unknown) => key === 'disabled' ? value : undefined }));
jest.mock('@expo/ui/swift-ui', () => {
  const passthrough = ({ children }: { children: React.ReactNode }) => children;
  return {
    ProgressView: () => mockProgress(),
    ContextMenu: Object.assign(passthrough, { Trigger: passthrough, Items: passthrough }),
    useNativeState: (value: string) => jest.requireActual('react').useRef({ value }).current,
    TextField: (props: { ref?: { current: unknown } }) => { if (props.ref) props.ref.current = { blur: mockBlur }; mockField(props); return null; },
    Button: ({ testID, onPress, modifiers }: { modifiers: unknown[]; testID: string; onPress: () => void }) => {
      if (modifiers.includes(true)) mockActions.delete(testID);
      else mockActions.set(testID, onPress);
      return null;
    },
    Alert: Object.assign(({ isPresented, children }: { isPresented: boolean; children: React.ReactNode }) =>
      isPresented ? children : null, { Trigger: passthrough, Actions: passthrough }),
    Toolbar: Object.assign(passthrough, { Content: passthrough }),
    BottomSheet: passthrough, NavigationStack: passthrough, ToolbarItem: passthrough,
    ScrollView: passthrough, HStack: passthrough, Text: ({ children }: { children: unknown }) => { mockText(children); return null; }, Spacer: () => null,
    VStack: passthrough, ZStack: passthrough,
  };
});
jest.mock('../editor', () => ({
  DescriptionEditor: (props: object) => { mockEditor(props); return null; },
  MarkdownDescriptionField: (props: object) => { mockMarkdown(props); return null; },
}));

interface EditorProps { markdown: string; editable: boolean; layout: string; testID: string; onPress(): void }
interface MarkdownProps {
  markdown: string; draft: string; autoFocus?: boolean; placeholder?: string;
  onChange(value: string): void; onFocusChange(focused: boolean): void;
}
/** The props of the last render, or undefined when the last render showed the other view. */
function shown() {
  const editor = mockEditor.mock.invocationCallOrder.at(-1) ?? -1;
  const field = mockMarkdown.mock.invocationCallOrder.at(-1) ?? -1;
  return {
    editor: editor > field ? mockEditor.mock.calls.at(-1)![0] as EditorProps : undefined,
    field: field > editor ? mockMarkdown.mock.calls.at(-1)![0] as MarkdownProps : undefined,
  };
}

async function press(id: string) {
  await act(async () => mockActions.get(id)!());
}

beforeEach(() => {
  mockActions.clear();
  mockEditor.mockClear();
  mockMarkdown.mockClear();
});

async function setup(description = 'original') {
  const server = new MemoryDeckServer({ user: { uid: 'a', displayName: 'A' } });
  const board = server.addBoard({ title: 'Board', color: '0082C9' });
  const stack = server.addStack(board, { title: 'Todo', order: 0 });
  const id = server.addCard(stack, { title: 'Card', description, order: 0 });
  const store = new MemoryDeckStore(server);
  const controller = new DeckBoardController(store, (await store.listBoards())[0]);
  await controller.refresh();
  const root = createRoot();
  return { root, controller, server, id };
}

/** The sheet's side of the field (Task 15): it holds the draft and writes nothing until Done. */
function Sheet({ markdown, onDraft }: { markdown: string; onDraft?: (draft: string) => void }) {
  const [draft, setDraft] = useState(markdown);
  return <CardDescriptionField markdown={markdown} draft={draft} docKey="1:7" onChange={value => {
    setDraft(value);
    onDraft?.(value);
  }} />;
}

test('tapping the description shows the markdown field focused', async () => {
  const root = createRoot();
  await act(async () => root.render(<Sheet markdown="original" />));
  expect(shown().editor).toMatchObject({
    markdown: 'original', editable: false, layout: 'inline', testID: 'card-description-edit',
  });
  expect(mockMarkdown).not.toHaveBeenCalled();
  await act(async () => shown().editor!.onPress());
  expect(shown().field).toMatchObject({ markdown: 'original', draft: 'original', autoFocus: true });
  await act(async () => shown().field!.onFocusChange(true));
  expect(shown().field).toBeDefined();
  await act(async () => shown().field!.onFocusChange(false));
  expect(shown().editor).toMatchObject({ markdown: 'original', editable: false });
  await act(async () => root.unmount());
});

test('typing calls onChange with raw markdown', async () => {
  const root = createRoot();
  const onDraft = jest.fn();
  await act(async () => root.render(<Sheet markdown="" onDraft={onDraft} />));
  // An empty description is the placeholder field itself: tapping it focuses it natively.
  expect(shown().field).toMatchObject({ placeholder: 'Description', autoFocus: false, draft: '' });
  await act(async () => shown().field!.onFocusChange(true));
  const raw = '# Plan\r\n\n- [ ] **ship**  \n';
  await act(async () => shown().field!.onChange(raw));
  expect(onDraft).toHaveBeenLastCalledWith(raw);
  expect(shown().field).toBeDefined();
  await act(async () => shown().field!.onFocusChange(false));
  expect(shown().editor).toMatchObject({ markdown: raw, editable: false, layout: 'inline' });
  await act(async () => root.unmount());
});

test('unedited description with trailing whitespace and CRLF yields no description write', async () => {
  const source = 'Line one  \r\nLine two\r\n\r\n- item \t\n\n  ';
  const { root, controller, id } = await setup(source);
  const card = controller.card(id)!;
  expect(card.description).toBe(source);
  const base = cardDraftOf(card);
  let draft = base.description;
  await act(async () => root.render(<Sheet markdown={card.description} onDraft={value => { draft = value; }} />));
  expect(shown().editor!.markdown).toBe(source);
  await act(async () => shown().editor!.onPress());
  const field = shown().field!;
  expect([field.markdown, field.draft]).toEqual([source, source]);
  await act(async () => field.onFocusChange(true));
  // A native field may echo its unchanged text.
  await act(async () => field.onChange(source));
  await act(async () => field.onFocusChange(false));
  expect(shown().editor!.markdown).toBe(source);
  expect(cardWrites(base, { ...base, description: draft })).toEqual([]);
  await act(async () => root.unmount());
});

/** Today's card screen (until Task 15) saves the description when the field loses focus. */
function Interim({ controller, id }: { controller: DeckBoardController; id: number }) {
  useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  return <CardScreenDescription controller={controller} id={id} />;
}

async function edit(text: string) {
  await act(async () => shown().editor!.onPress());
  await act(async () => shown().field!.onFocusChange(true));
  await act(async () => shown().field!.onChange(text));
  await act(async () => shown().field!.onFocusChange(false));
}

test('interim: leaving the field saves the raw markdown as plain text, only when changed', async () => {
  const { root, controller, server, id } = await setup();
  const save = jest.spyOn(controller, 'saveDescription');
  await act(async () => root.render(<Interim controller={controller} id={id} />));
  await edit('original');
  expect(save).not.toHaveBeenCalled();
  await edit('  *new*\r\n');
  expect(save).toHaveBeenCalledWith(id, { original: 'original', markdown: '  *new*\r\n', plain: true });
  await act(async () => controller.flush());
  expect(server.card(id)?.description).toBe('  *new*\r\n');
  expect(shown().editor!.markdown).toBe('  *new*\r\n');
  expect(server.calls.filter(call => call.startsWith('PUT'))).toHaveLength(1);
  await act(async () => root.unmount());
});

test('interim: closing the card while editing saves the draft', async () => {
  const { root, controller, server, id } = await setup();
  await act(async () => root.render(<Interim controller={controller} id={id} />));
  await act(async () => shown().editor!.onPress());
  await act(async () => shown().field!.onChange('typed'));
  await act(async () => root.unmount());
  await act(async () => controller.flush());
  expect(server.card(id)?.description).toBe('typed');
});

test('interim: a rejected save offers Resume and Discard', async () => {
  const { root, controller, server, id } = await setup();
  await act(async () => root.render(<Interim controller={controller} id={id} />));
  server.failNext(500, { method: 'PUT' });
  const markdown = '  **draft**\n\n';
  await edit(markdown);
  await act(async () => controller.flush());
  expect(controller.getSnapshot().notice).toMatch(/save/);
  expect(controller.card(id)?.description).toBe('original');
  expect(mockText).toHaveBeenCalledWith('Couldn’t save description. Your draft is available.');
  await press('resume-description');
  expect(shown().field).toMatchObject({ markdown: 'original', draft: markdown, autoFocus: true });
  await act(async () => shown().field!.onFocusChange(true));
  await act(async () => shown().field!.onFocusChange(false));
  await act(async () => controller.flush());
  expect(server.card(id)?.description).toBe(markdown);
  expect(controller.descriptionDraft(id)).toBeUndefined();

  server.failNext(500, { method: 'PUT' });
  await edit('second');
  await act(async () => controller.flush());
  mockActions.clear();
  await act(async () => root.render(<Interim controller={controller} id={id} />));
  await press('discard-description-draft');
  expect(controller.descriptionDraft(id)).toBeUndefined();
  expect(shown().editor!.markdown).toBe(markdown);
  await act(async () => root.unmount());
});

test('a removed comment leaves selectable draft text and unlocks other edits', async () => {
  const root = createRoot();
  const show = (ids: number[]) => act(async () => root.render(<Comments discussion={{
    comments: ids.map(id => ({ id, message: 'old', isOwn: true, authorId: 'a', authorDisplayName: 'A', created: '' })),
    busy: false, failed: false, draft: { read: () => 'hello', write: jest.fn(), subscribe: () => jest.fn() }, send: jest.fn(), reload: jest.fn(),
  }} />));
  await show([1, 2]);
  await press('edit-comment-1');
  expect(mockActions.has('edit-comment-2')).toBe(false);
  await act(async () => mockField.mock.calls.at(-1)![0].onTextChange('draft'));
  await show([2]);
  expect(mockText).toHaveBeenCalledWith('draft');
  await press('edit-comment-2');
  await press('dismiss-comment-1');
  await act(async () => root.unmount());
});

test('Send releases composer focus before the discussion refreshes', async () => {
  const root = createRoot();
  const send = jest.fn(async () => true);
  await act(async () => root.render(<CommentField initial="hello" discussion={{
    comments: [], busy: false, failed: false, draft: { read: () => 'hello', write: jest.fn(), subscribe: () => jest.fn() }, reload: jest.fn(), send,
  }} />));
  await press('send-comment');
  expect(mockBlur).toHaveBeenCalledTimes(1);
  expect(mockBlur.mock.invocationCallOrder[0]).toBeLessThan(send.mock.invocationCallOrder[0]);
  expect(mockField.mock.calls.at(-1)![0].autoFocus).toBe(false);
  await act(async () => root.unmount());
});

test.each([false, true])('reopening inherits pending Send and syncs completion (edited %s)', async edited => {
  const { root, controller, server, id } = await setup();
  controller.setCommentDraft(id, 'hello');
  function Composer() {
    const discussion = useDiscussion(controller, id, jest.fn());
    return <CommentField initial={controller.commentDraft(id)} discussion={discussion}
      onDraft={value => controller.setCommentDraft(id, value)} />;
  }
  server.hold({ method: 'POST' });
  await act(async () => root.render(<Composer key="first" />));
  await press('send-comment');
  mockProgress.mockClear();
  await act(async () => root.render(<Composer key="second" />));
  expect(mockActions.has('send-comment')).toBe(false);
  expect(mockProgress).toHaveBeenCalled();
  const field = mockField.mock.calls.at(-1)![0];
  expect(field.text.value).toBe('hello');
  if (edited) await act(async () => {
    field.text.value = 'next';
    field.onTextChange('next');
  });
  await act(async () => {
    server.release();
    await controller.flush();
  });
  expect(mockField.mock.calls.at(-1)![0].text.value).toBe(edited ? 'next' : '');
  expect(mockActions.has('send-comment')).toBe(edited);
  expect(await controller.listComments(id)).toHaveLength(1);
  await act(async () => root.unmount());
});

test('identical retyping in the outgoing composer survives confirmed replacement', async () => {
  const { root, controller, server, id } = await setup();
  controller.setCommentDraft(id, 'hello');
  function Composer() {
    return <CommentField discussion={useDiscussion(controller, id, jest.fn())} />;
  }
  server.hold({ method: 'POST' });
  await act(async () => root.render(<Composer />));
  await press('send-comment');
  const outgoing = mockField.mock.calls.at(-1)![0];
  const revision = controller.commentRevision(id);
  const stop = controller.onCommentClear(id, () => {
    outgoing.text.value = '';
    outgoing.text.value = 'hello';
    outgoing.onTextChange('');
    outgoing.onTextChange('hello');
  });
  await act(async () => {
    server.release();
    await controller.flush();
  });
  stop();
  expect((await controller.listComments(id)).map(c => c.message)).toEqual(['hello']);
  expect([mockField.mock.calls.at(-1)![0].text.value, controller.commentDraft(id)]).toEqual(['hello', 'hello']);
  expect(controller.commentRevision(id)).toBe(revision + 2);
  await act(async () => root.unmount());
});

test.each(['before commit', 'after remount', 'after newer typing'])(
  'a keystroke after the matching clear read survives replacement, event %s', async timing => {
    const { root, controller, server, id } = await setup();
    controller.setCommentDraft(id, 'hello');
    function Composer() {
      const discussion = useDiscussion(controller, id, jest.fn());
      return <CommentField initial={controller.commentDraft(id)} discussion={discussion}
        onDraft={value => controller.setCommentDraft(id, value)} />;
    }
    server.hold({ method: 'POST' });
    await act(async () => root.render(<Composer />));
    await press('send-comment');
    const outgoing = mockField.mock.calls.at(-1)![0];
    // Registered after the field's clear guard, before React commits the replacement.
    const unsubscribe = controller.onCommentClear(id, () => {
      outgoing.text.value = 'hello!';
      if (timing === 'before commit') outgoing.onTextChange('hello!');
    });
    await act(async () => {
      server.release();
      await controller.flush();
      if (timing !== 'before commit') root.render(<Composer key="replacement" />);
    });
    unsubscribe();
    const active = mockField.mock.calls.at(-1)![0];
    expect(active.text.value).toBe('hello!');
    const expected = timing === 'after newer typing' ? 'latest' : 'hello!';
    if (timing === 'after newer typing') await act(async () => {
      active.text.value = expected;
      active.onTextChange(expected);
    });
    if (timing !== 'before commit') await act(async () => outgoing.onTextChange('hello!'));
    expect(controller.commentDraft(id)).toBe(expected);
    expect(mockField.mock.calls.at(-1)![0].text.value).toBe(expected);
    await press('send-comment');
    expect((await controller.listComments(id)).map(c => c.message)).toContain(expected);
    expect(controller.commentDraft(id)).toBe('');
    await act(async () => root.unmount());
  });

test.each([true, false])('Send samples native text before its event, retyped %s', async retyped => {
  const { root, controller, server, id } = await setup();
  controller.setCommentDraft(id, 'old');
  function Composer() {
    return <CommentField discussion={useDiscussion(controller, id, jest.fn())} />;
  }
  server.hold({ method: 'POST' });
  await act(async () => root.render(<Composer />));
  const field = mockField.mock.calls.at(-1)![0];
  field.text.value = 'submitted';
  await press('send-comment');
  await act(async () => field.onTextChange('submitted'));
  if (retyped) await act(async () => {
    // Both events arrive after the native field has returned to the original string.
    field.onTextChange('');
    field.onTextChange('submitted');
  });
  await act(async () => {
    server.release();
    await controller.flush();
  });
  const expected = retyped ? 'submitted' : '';
  expect(controller.commentDraft(id)).toBe(expected);
  expect(mockField.mock.calls.at(-1)![0].text.value).toBe(expected);
  expect((await controller.listComments(id)).map(c => c.message)).toEqual(['submitted']);
  await act(async () => root.unmount());
});

test.each(['next', 'hello', ''])('completion respects delayed native edits with retained text "%s"', async retained => {
  const { root, controller, server, id } = await setup();
  controller.setCommentDraft(id, 'hello');
  function Composer() {
    const discussion = useDiscussion(controller, id, jest.fn());
    return <CommentField initial={controller.commentDraft(id)} discussion={discussion}
      onDraft={value => controller.setCommentDraft(id, value)} />;
  }
  server.hold({ method: 'POST' });
  await act(async () => root.render(<Composer />));
  await press('send-comment');
  const field = mockField.mock.calls.at(-1)![0];
  let native = 'hello';
  const writes: (() => void)[] = [];
  Object.defineProperty(field.text, 'value', {
    get: () => native,
    set: (value: string) => writes.push(() => { native = value; }),
  });
  if (retained === 'next') {
    native = retained;
    await act(async () => field.onTextChange(native));
  }
  // With no pending edit, type into the cleared composer before any JS writes land.
  if (retained) native = 'next!';
  await act(async () => {
    server.release();
    await controller.flush();
  });
  const active = mockField.mock.calls.at(-1)![0];
  if (!retained) {
    expect(active.text.value).toBe('');
    active.text.value = 'next!';
  }
  await act(async () => active.onTextChange('next!'));
  writes.forEach(apply => apply());
  expect(active.text.value).toBe('next!');
  expect(controller.commentDraft(id)).toBe('next!');
  await press('send-comment');
  expect((await controller.listComments(id)).map(c => c.message)).toContain('next!');
  await act(async () => root.unmount());
});

test.each([true, false])('rejected blur leaves draft handling to send result %s', async success => {
  const { root, controller, server, id } = await setup();
  controller.setCommentDraft(id, 'hello');
  if (!success) server.failNext(500, { method: 'POST' });
  function Composer() {
    const discussion = useDiscussion(controller, id, jest.fn());
    return <CommentField initial={controller.commentDraft(id)} discussion={discussion} />;
  }
  const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const error = jest.spyOn(console, 'error').mockImplementation(() => {});
  mockBlur.mockRejectedValueOnce(new Error('view gone'));
  try {
    await act(async () => root.render(<Composer />));
    await press('send-comment');
    expect(mockField.mock.calls.at(-1)![0].text.value).toBe(success ? '' : 'hello');
    expect(controller.commentDraft(id)).toBe(success ? '' : 'hello');
    if (!success) expect(controller.getSnapshot().notice).toContain('comment');
    expect(warning).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  } finally {
    warning.mockRestore();
    error.mockRestore();
    await act(async () => root.unmount());
  }
});

test('a rejected comment write keeps the draft and allows retry', async () => {
  const { root, controller, id } = await setup();
  controller.setCommentDraft(id, 'hello');
  const notify = jest.fn();
  const write = jest.spyOn(controller, 'writeComment').mockRejectedValueOnce(new Response(null, { status: 503 }));
  function Composer() {
    const discussion = useDiscussion(controller, id, notify);
    return <CommentField initial={controller.commentDraft(id)} discussion={discussion} />;
  }
  await act(async () => root.render(<Composer />));
  await press('send-comment');
  expect(notify).toHaveBeenCalledTimes(1);
  expect(notify).toHaveBeenCalledWith(expect.stringMatching(/may already be posted.*503/));
  expect(mockField.mock.calls.at(-1)![0].text.value).toBe('hello');
  await press('send-comment');
  expect(write).toHaveBeenCalledTimes(2);
  expect(mockField.mock.calls.at(-1)![0].text.value).toBe('');
  await act(async () => root.unmount());
});
