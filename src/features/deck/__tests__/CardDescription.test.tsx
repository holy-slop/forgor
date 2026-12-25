import { act, useState } from 'react';
import { createRoot } from 'test-renderer';

import { makeWorkspace } from '../../../data/store/__tests__/fixtures';
import type { BoardSession } from '../../../data/store/boardSession';
import { CommentField, Comments, useDiscussion } from '../CardComments';
import { CardDescriptionField } from '../CardDescriptionField';
import { cardDraftOf, cardWrites } from '../details';

const mockActions = new Map<string, () => void>();
const mockText = jest.fn();
const mockField = jest.fn();
const mockProgress = jest.fn(() => null);
const mockBlur = jest.fn(async () => {});
const mockEditor = jest.fn();
const mockMarkdown = jest.fn();
const mockContainer = jest.fn();

jest.mock('../../../ui/theme', () => ({ rowChrome: () => [], fieldFill: () => undefined }));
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
    VStack: ({ children, modifiers }: { children: React.ReactNode; modifiers: unknown[] }) => {
      mockContainer(modifiers);
      return children;
    },
    ZStack: passthrough,
  };
});
jest.mock('../editor', () => ({
  DescriptionEditor: (props: object) => { mockEditor(props); return null; },
  MarkdownDescriptionField: (props: object) => { mockMarkdown(props); return null; },
}));

interface EditorProps { markdown: string; testID: string; onPress(): void }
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

async function setup(description = 'original', { readOnly = false } = {}) {
  const { workspace, ids } = await makeWorkspace({
    boards: [{ title: 'Board', columns: [{ title: 'Todo', cards: [{ title: 'Card', description }] }] }],
  });
  if (readOnly) workspace.store.transact((tx) => {
    tx.put('boards', ids.Board, { ...tx.get('boards', ids.Board)!.data, canEdit: false, canManage: false });
  });
  const session = workspace.boardSession(ids.Board);
  const root = createRoot();
  return { root, session, id: ids.Card };
}

/** The messages of the card's comments, oldest first. */
const messages = (session: BoardSession, id: string) => session.comments(id).map(c => c.message);

/** Runs `then` once, when Send clears the card's comment draft (after the comment is written). */
function onClear(session: BoardSession, id: string, then: () => void) {
  let done = false;
  return session.subscribe(() => {
    if (done || session.commentDraft(id) !== '') return;
    done = true;
    then();
  });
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
    markdown: 'original', testID: 'card-description-edit',
  });
  expect(mockMarkdown).not.toHaveBeenCalled();
  await act(async () => shown().editor!.onPress());
  expect(shown().field).toMatchObject({ markdown: 'original', draft: 'original', autoFocus: true });
  await act(async () => shown().field!.onFocusChange(true));
  expect(shown().field).toBeDefined();
  await act(async () => shown().field!.onFocusChange(false));
  expect(shown().editor).toMatchObject({ markdown: 'original' });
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
  expect(shown().editor).toMatchObject({ markdown: raw });
  await act(async () => root.unmount());
});

test('unedited description with trailing whitespace and CRLF yields no description write', async () => {
  const source = 'Line one  \r\nLine two\r\n\r\n- item \t\n\n  ';
  const { root, session, id } = await setup(source);
  const card = session.card(id)!;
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

test('a pending save shows its progress and keeps the field from being edited', async () => {
  const root = createRoot();
  const onChange = jest.fn();
  const render = (pending: boolean, draft: string) => act(async () => root.render(
    <CardDescriptionField markdown="" draft={draft} docKey="1:7" onChange={onChange}
      recovery={{ pending, markdown: 'saving', onDiscard: jest.fn() }} />));
  // Even the empty placeholder field (an editable TextField) is disabled while the save runs.
  mockContainer.mockClear();
  await render(true, '');
  expect(mockText).toHaveBeenCalledWith('Saving description…');
  expect(mockContainer.mock.calls.at(-1)![0]).toContain(true);
  await render(true, 'text');
  await act(async () => shown().editor!.onPress());
  expect(shown().editor).toBeDefined();
  await render(false, 'text');
  expect(mockContainer.mock.calls.at(-1)![0]).not.toContain(true);
  expect(mockActions.has('resume-description')).toBe(true);
  await act(async () => root.unmount());
});

const comment = (id: string) => ({ id, cardId: 'card', message: 'old', author: '', createdAt: '', mine: true });
const quiet = { read: () => 'hello', write: jest.fn(), subscribe: () => jest.fn() };

test('a removed comment leaves selectable draft text and unlocks other edits', async () => {
  const root = createRoot();
  const show = (ids: string[]) => act(async () => root.render(<Comments discussion={{
    comments: ids.map(comment), draft: quiet, send: jest.fn(),
  }} />));
  await show(['1', '2']);
  await press('edit-comment-1');
  expect(mockActions.has('edit-comment-2')).toBe(false);
  // The composer is the section's last row; find the comment being edited.
  const editField = mockField.mock.calls.map(([props]) => props).findLast(props => props.testID === 'edit-comment-field');
  await act(async () => editField.onTextChange('draft'));
  await show(['2']);
  expect(mockText).toHaveBeenCalledWith('draft');
  await press('edit-comment-2');
  await press('dismiss-comment-1');
  await act(async () => root.unmount());
});

test('Send releases composer focus before the comment is written', async () => {
  const root = createRoot();
  const send = jest.fn(() => true);
  await act(async () => root.render(<CommentField initial="hello" discussion={{ comments: [], draft: quiet, send }} />));
  await press('send-comment');
  expect(mockBlur).toHaveBeenCalledTimes(1);
  expect(mockBlur.mock.invocationCallOrder[0]).toBeLessThan(send.mock.invocationCallOrder[0]);
  expect(mockField.mock.calls.at(-1)![0].autoFocus).toBe(false);
  await act(async () => root.unmount());
});

test.each([false, true])('Send writes the comment and clears the composer at once; a reopened composer is free (typed %s)', async typed => {
  const { root, session, id } = await setup();
  session.setCommentDraft(id, 'hello');
  function Composer() {
    return <Comments discussion={useDiscussion(session, id)} />;
  }
  await act(async () => root.render(<Composer key="first" />));
  await press('send-comment');
  expect(session.commentDraft(id)).toBe('');
  expect(messages(session, id)).toEqual(['hello']);
  expect(mockText).toHaveBeenCalledWith('hello');
  await act(async () => root.render(<Composer key="second" />));
  const field = mockField.mock.calls.at(-1)![0];
  expect(field.text.value).toBe('');
  if (typed) await act(async () => {
    field.text.value = 'next';
    field.onTextChange('next');
  });
  expect(mockField.mock.calls.at(-1)![0].text.value).toBe(typed ? 'next' : '');
  expect(session.commentDraft(id)).toBe(typed ? 'next' : '');
  expect(messages(session, id)).toEqual(['hello']);
  await act(async () => root.unmount());
});

test('identical retyping in the outgoing composer survives the replacement', async () => {
  const { root, session, id } = await setup();
  session.setCommentDraft(id, 'hello');
  function Composer() {
    return <CommentField discussion={useDiscussion(session, id)} />;
  }
  await act(async () => root.render(<Composer />));
  const outgoing = mockField.mock.calls.at(-1)![0];
  // Retyped while Send clears the draft (before the field is replaced).
  const stop = onClear(session, id, () => {
    outgoing.text.value = '';
    outgoing.text.value = 'hello';
    outgoing.onTextChange('');
    outgoing.onTextChange('hello');
  });
  await press('send-comment');
  stop();
  expect(messages(session, id)).toEqual(['hello']);
  expect([mockField.mock.calls.at(-1)![0].text.value, session.commentDraft(id)]).toEqual(['hello', 'hello']);
  await act(async () => root.unmount());
});

test.each(['before commit', 'after remount', 'after newer typing'])(
  'a keystroke after the matching clear read survives replacement, event %s', async timing => {
    const { root, session, id } = await setup();
    session.setCommentDraft(id, 'hello');
    function Composer() {
      return <CommentField initial={session.commentDraft(id)} discussion={useDiscussion(session, id)}
        onDraft={value => session.setCommentDraft(id, value)} />;
    }
    await act(async () => root.render(<Composer />));
    const outgoing = mockField.mock.calls.at(-1)![0];
    // Registered after the field's own subscription, before React commits the replacement.
    const unsubscribe = onClear(session, id, () => {
      outgoing.text.value = 'hello!';
      if (timing === 'before commit') outgoing.onTextChange('hello!');
    });
    await press('send-comment');
    if (timing !== 'before commit') await act(async () => root.render(<Composer key="replacement" />));
    unsubscribe();
    const active = mockField.mock.calls.at(-1)![0];
    expect(active.text.value).toBe('hello!');
    const expected = timing === 'after newer typing' ? 'latest' : 'hello!';
    if (timing === 'after newer typing') await act(async () => {
      active.text.value = expected;
      active.onTextChange(expected);
    });
    if (timing !== 'before commit') await act(async () => outgoing.onTextChange('hello!'));
    expect(session.commentDraft(id)).toBe(expected);
    expect(mockField.mock.calls.at(-1)![0].text.value).toBe(expected);
    await press('send-comment');
    expect(messages(session, id)).toContain(expected);
    expect(session.commentDraft(id)).toBe('');
    await act(async () => root.unmount());
  });

test.each([true, false])('Send samples native text before its event; late events of the replaced field are ignored, retyped %s', async retyped => {
  const { root, session, id } = await setup();
  session.setCommentDraft(id, 'old');
  function Composer() {
    return <CommentField discussion={useDiscussion(session, id)} />;
  }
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
  // Send cleared the draft and replaced the field at once: the old field's events come too late.
  expect(session.commentDraft(id)).toBe('');
  expect(mockField.mock.calls.at(-1)![0].text.value).toBe('');
  expect(messages(session, id)).toEqual(['submitted']);
  await act(async () => root.unmount());
});

test.each([true, false])('after Send a fresh composer takes new typing; a late event of the old field is ignored (late %s)', async late => {
  const { root, session, id } = await setup();
  session.setCommentDraft(id, 'hello');
  function Composer() {
    return <CommentField initial={session.commentDraft(id)} discussion={useDiscussion(session, id)}
      onDraft={value => session.setCommentDraft(id, value)} />;
  }
  await act(async () => root.render(<Composer />));
  const outgoing = mockField.mock.calls.at(-1)![0];
  await press('send-comment');
  // Send cleared the draft: the field was replaced by an empty one.
  const active = mockField.mock.calls.at(-1)![0];
  expect(active.text).not.toBe(outgoing.text);
  expect(active.text.value).toBe('');
  if (late) await act(async () => outgoing.onTextChange('hello'));
  active.text.value = 'next!';
  await act(async () => active.onTextChange('next!'));
  expect(session.commentDraft(id)).toBe('next!');
  expect(mockField.mock.calls.at(-1)![0].text.value).toBe('next!');
  await press('send-comment');
  expect(messages(session, id)).toEqual(['hello', 'next!']);
  expect(session.commentDraft(id)).toBe('');
  await act(async () => root.unmount());
});

test.each([true, false])('a rejected blur leaves the draft to the write (board editable %s)', async editable => {
  const { root, session, id } = await setup('original', { readOnly: !editable });
  session.setCommentDraft(id, 'hello');
  function Composer() {
    return <CommentField initial={session.commentDraft(id)} discussion={useDiscussion(session, id)} />;
  }
  const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const error = jest.spyOn(console, 'error').mockImplementation(() => {});
  mockBlur.mockRejectedValueOnce(new Error('view gone'));
  try {
    await act(async () => root.render(<Composer />));
    await press('send-comment');
    // An editable board takes the comment; a read-only one keeps the draft and says why.
    const kept = editable ? '' : 'hello';
    expect(mockField.mock.calls.at(-1)![0].text.value).toBe(kept);
    expect(session.commentDraft(id)).toBe(kept);
    expect(messages(session, id)).toEqual(editable ? ['hello'] : []);
    if (!editable) expect(session.getSnapshot().notice).toBe('This board is read-only.');
    expect(warning).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  } finally {
    warning.mockRestore();
    error.mockRestore();
    await act(async () => root.unmount());
  }
});
