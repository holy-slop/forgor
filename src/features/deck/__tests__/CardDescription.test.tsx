import { act, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'test-renderer';

import { DeckBoardController, MemoryDeckServer, MemoryDeckStore } from '../../../data/deck';
import { CommentField, Comments, useDiscussion } from '../CardComments';
import { CardDescription, useDescriptionNavigation } from '../CardDescription';

const mockActions = new Map<string, () => void>();
const mockDecision = jest.fn();
const mockMode = jest.fn();
const mockFields = jest.fn();
let mockBack: () => void;
const mockText = jest.fn();
const mockField = jest.fn();
const mockProgress = jest.fn(() => null);
const mockBlur = jest.fn(async () => {});
let mockDirty: (dirty: boolean) => void;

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
jest.mock('../editor', () => {
  const field = (mode: string) => (props: {
    ref?: React.Ref<unknown>; onDirtyChange: typeof mockDirty; markdown: string;
  }) => {
    const { useImperativeHandle } = jest.requireActual('react');
    useImperativeHandle(props.ref, () => ({ decideSave: mockDecision }));
    mockFields(mode, props.markdown);
    if (props.onDirtyChange) mockDirty = props.onDirtyChange;
    return null;
  };
  return {
    chooseEditorMode: (value: string) => mockMode(value),
    DescriptionEditor: field('rich'), MarkdownDescriptionField: field('markdown'),
  };
});

async function press(id: string) {
  await act(async () => mockActions.get(id)!());
}

beforeEach(() => {
  mockActions.clear();
  mockFields.mockClear();
  mockMode.mockReturnValue('rich');
});

async function setup() {
  const server = new MemoryDeckServer({ user: { uid: 'a', displayName: 'A' } });
  const board = server.addBoard({ title: 'Board', color: '0082C9' });
  const stack = server.addStack(board, { title: 'Todo', order: 0 });
  const id = server.addCard(stack, { title: 'Card', description: 'original', order: 0 });
  const store = new MemoryDeckStore(server);
  const controller = new DeckBoardController(store, (await store.listBoards())[0]);
  await controller.refresh();
  const root = createRoot();
  function Screen() {
    const [path, setPath] = useState(['card']);
    const nav = useDescriptionNavigation(path, setPath);
    mockBack = () => nav.onPathChange(['card']);
    useSyncExternalStore(controller.subscribe, controller.getSnapshot);
    return <>
      <CardDescription controller={controller} id={id} open={nav.open} />
      {path.at(-1) === 'description' ? nav.editor : null}
    </>;
  }
  await act(async () => root.render(<Screen />));
  return { root, controller, server, id };
}

test.each(['cancel-description', 'back'])('%s flushes before dirty arrives, Save retries unavailable flush', async action => {
  const { root, controller, server, id } = await setup();
  await press('edit-description');
  mockDecision.mockResolvedValueOnce({ write: true, reason: 'edited', markdown: 'pending' });
  if (action === 'back') await act(async () => mockBack());
  else await press(action);
  await press('keep-description');
  await act(async () => mockDirty(true));
  server.tamper(id, { description: 'new server text' });
  await act(async () => controller.refresh());
  mockDecision.mockResolvedValueOnce({ write: false, reason: 'not-loaded' });
  await press('save-description');
  expect(mockFields).toHaveBeenLastCalledWith('rich', 'original');
  mockDecision.mockResolvedValueOnce({ write: true, reason: 'edited', markdown: 'confirmed' });
  await press('save-description');
  await act(async () => controller.flush());
  expect(server.card(id)?.description).toBe('confirmed');
  expect(controller.getSnapshot().notice).toMatch(/changed elsewhere/);
  await act(async () => root.unmount());
});

test.each(['edit-description', 'edit-markdown'])('%s recovers exact draft after rejected PUT and retries', async action => {
  const { root, controller, server, id } = await setup();
  server.failNext(500, { method: 'PUT' });
  await press(action);
  await act(async () => mockDirty(true));
  const markdown = '  **draft**\n\n';
  mockDecision.mockResolvedValueOnce({ write: true, markdown });
  await press('save-description');
  await act(async () => controller.flush());
  expect(controller.getSnapshot().notice).toMatch(/save/);
  expect(controller.card(id)?.description).toBe('original');
  await press('resume-description');
  expect(mockFields).toHaveBeenLastCalledWith(action === 'edit-description' ? 'rich' : 'markdown', markdown);
  mockDecision.mockResolvedValueOnce({ write: false, reason: 'untouched', markdown });
  await press('save-description');
  await act(async () => controller.flush());
  expect(server.card(id)?.description).toBe(markdown);
  expect(controller.descriptionDraft(id)).toBeUndefined();
  await act(async () => root.unmount());
});

test.each(['edit-description', 'edit-markdown'])('%s can use plain text and leave untouched source alone', async id => {
  mockMode.mockReturnValue(id === 'edit-description' ? 'markdown' : 'rich');
  const { root, server } = await setup();
  await press(id);
  expect(mockFields).toHaveBeenLastCalledWith('markdown', 'original');
  mockDecision.mockReturnValueOnce({ write: false, reason: 'untouched' });
  await press('cancel-description');
  expect(mockActions.has('discard-description')).toBe(false);
  expect(server.calls.some(call => call.startsWith('PUT'))).toBe(false);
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

test('a rejected editor flush leaves Save available for retry', async () => {
  const { root, controller, server, id } = await setup();
  await press('edit-description');
  await act(async () => mockDirty(true));
  mockDecision.mockRejectedValueOnce(new Error('view gone'));
  await press('save-description');
  expect(mockText).toHaveBeenCalledWith('Editor unavailable. Try saving again.');
  expect(server.card(id)?.description).toBe('original');
  mockDecision.mockResolvedValueOnce({ write: true, markdown: 'retry' });
  await press('save-description');
  await act(async () => controller.flush());
  expect(server.card(id)?.description).toBe('retry');
  await act(async () => root.unmount());
});
