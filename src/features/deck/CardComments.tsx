import {
  Button, ContextMenu, HStack, Image, Spacer, Text, TextField, type TextFieldRef, useNativeState, VStack,
} from '@expo/ui/swift-ui';
import {
  accessibilityLabel, buttonStyle, disabled, font, lineLimit, padding, textFieldStyle, textInputAutocapitalization,
  textSelection, tint,
} from '@expo/ui/swift-ui/modifiers';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import type { BoardSession, CommentChange } from '../../data/store/boardSession';
import type { Comment } from '../../model';
import { fieldFill, rowChrome, secondaryText } from '../../ui/theme';
import { commentAge } from './details';

/** Who wrote a comment: its author, or "You" for one written on this device. */
export const authorName = (comment: Pick<Comment, 'author'>) => comment.author || 'You';

const NO_COMMENTS: readonly Comment[] = [];

/** What the Comments section reads and changes. `editable` false: the board is read-only, the composer takes no text. */
export interface Discussion {
  comments: readonly Comment[];
  send(change: CommentChange): boolean;
  draft: { read(): string; write(value: string): void; subscribe(changed: () => void): () => void };
  editable?: boolean;
}

/**
 * The card's comments (oldest first) and the composer's draft, both on the device. A change is
 * written at once (`writeComment`); on a board that cannot be edited nothing is written and the
 * board says why, and the composer is disabled (a draft from before stays).
 */
export function useDiscussion(session: BoardSession, id: string): Discussion {
  // A card without comments reads a fresh empty list each time: keep one, so the read is stable.
  const read = useCallback(() => {
    const comments = session.comments(id);
    return comments.length ? comments : NO_COMMENTS;
  }, [session, id]);
  const comments = useSyncExternalStore(session.subscribe, read);
  const editable = useSyncExternalStore(session.subscribe, () => session.getSnapshot().board.canEdit);
  const draft = useMemo(() => ({
    read: () => session.commentDraft(id),
    write: (value: string) => session.setCommentDraft(id, value),
    subscribe: (changed: () => void) => session.subscribe(changed),
  }), [session, id]);
  const send = useCallback((change: CommentChange) => {
    const editable = session.getSnapshot().board.canEdit;
    session.writeComment(id, change);
    if (!editable) return false;
    if (change.kind === 'add') session.setCommentDraft(id, '');
    return true;
  }, [session, id]);
  return { comments, send, draft, editable };
}

type FieldProps = {
  discussion: Discussion; large?: boolean; editing?: Comment; close?: () => void; initial?: string; onDraft?: (value: string) => void;
  /** The board colour, for the send icon. */
  accent?: string;
};

export function CommentField(props: FieldProps) {
  const [revision, setRevision] = useState(0);
  const replace = useCallback(() => setRevision(previous => previous + 1), []);
  return <NativeCommentField key={revision} {...props} replace={replace} />;
}

function NativeCommentField({ discussion, large, editing, close, initial = '', onDraft, accent, replace }: FieldProps & { replace: () => void }) {
  const field = useRef<TextFieldRef>(null);
  const draft = editing ? undefined : discussion.draft;
  const seed = editing?.message ?? draft?.read() ?? initial;
  const text = useNativeState(seed);
  const [empty, setEmpty] = useState(!editing && !seed.trim());
  const observed = useRef(seed);
  const mounted = useRef(false);
  const sampledAtSend = useRef(false);

  // The event payload can lag behind native typing. Sample the live binding
  // before accepting an external revision, on Send and at the commit boundary.
  const capture = useCallback((source: 'sample' | 'send' | 'event' = 'sample') => {
    const live = text.value;
    // Send can observe a native edit before its notification. Count that edit
    // at Send. All subsequent events count even if the live text is identical.
    const newEvent = source === 'event' && !sampledAtSend.current;
    if (source === 'event') sampledAtSend.current = false;
    if (draft && (newEvent || live !== observed.current)) {
      observed.current = live;
      sampledAtSend.current = source === 'send';
      draft.write(live);
    }
    return live;
  }, [draft, text]);

  useLayoutEffect(() => {
    if (!draft) return;
    mounted.current = true;
    function reconcile() {
      const live = capture();
      if (live !== draft?.read()) replace();
      else setEmpty(!live.trim());
    }
    const stop = draft.subscribe(reconcile);
    // The outgoing field may have saved an edit after this render began.
    reconcile();
    return () => {
      mounted.current = false;
      stop();
      capture();
    };
  }, [capture, draft, replace]);

  function submit() {
    if (draft && !mounted.current) return;
    const live = capture('send');
    if (draft && live !== draft.read()) return;
    const message = live.trim();
    if (!message) return;
    // Dismissal can remove the native field before blur completes.
    void field.current?.blur().catch(() => {});
    if (editing) {
      if (message === editing.message || discussion.send({ kind: 'edit', id: editing.id, message })) close?.();
    } else {
      discussion.send({ kind: 'add', message });
    }
  }

  // Like an iOS composer: a rounded, filled, growing field with a send icon at its trailing edge.
  // The icon fits beside the field at every text size; the edit row's text buttons stack below
  // it at large sizes.
  const stacked = large && !!editing;
  const blank = empty;
  // A read-only board's composer takes no text it could never send.
  const locked = !editing && discussion.editable === false;
  const fieldModifiers = [...(large ? [lineLimit(4)] : []), ...(locked ? [disabled(true)] : []), textFieldStyle('plain'),
    padding({ horizontal: 12, vertical: 8 }), fieldFill(18), textInputAutocapitalization('never'),
    accessibilityLabel(editing ? 'Edit comment' : 'Add Comment')];
  const onTextChange = (value: string) => {
    if (draft) {
      if (!mounted.current) return;
      capture('event');
    } else {
      setEmpty(!value.trim());
      onDraft?.(value);
    }
  };
  const input = (
    <TextField ref={field} text={text} testID={editing ? 'edit-comment-field' : 'add-comment-field'}
      placeholder={editing ? 'Comment' : 'Add Comment'} axis="vertical" autoFocus={!!editing}
      modifiers={fieldModifiers} onTextChange={onTextChange} />
  );
  if (!editing) return (
    <HStack spacing={8} modifiers={[buttonStyle('borderless'), ...rowChrome(10)]}>
      {input}
      <Button testID="send-comment" onPress={submit}
        modifiers={[...(accent ? [tint(accent)] : []), disabled(blank || locked), accessibilityLabel('Send')]}>
        <Image systemName="arrow.up.circle.fill" size={30} />
      </Button>
    </HStack>
  );
  const Layout = stacked ? VStack : HStack;
  return (
    <Layout spacing={8} modifiers={[buttonStyle('borderless'), ...rowChrome(10)]}>
      {input}
      <HStack spacing={16}>
        {stacked ? <Spacer /> : null}
        <Button testID="cancel-comment" label="Cancel" onPress={close}
          modifiers={[accessibilityLabel('Cancel comment edit')]} />
        <Button testID="save-comment" label="Save"
          modifiers={[disabled(blank), accessibilityLabel('Save comment')]}
          onPress={submit} />
      </HStack>
    </Layout>
  );
}

/** The Comments section's rows; the composer is its last row, at every text size. */
export function Comments({ discussion, large, accent }: { discussion: Discussion; large?: boolean; accent?: string }) {
  const { comments, send } = discussion;
  const [editing, setEditing] = useState<Comment>();
  const draft = useRef('');
  const [missing, setMissing] = useState<{ id: string; message: string }[]>([]);
  useEffect(() => {
    if (!editing || comments.some(comment => comment.id === editing.id)) return;
    const message = draft.current;
    setMissing(previous => [...previous, { id: editing.id, message }]);
    setEditing(undefined);
  }, [comments, editing]);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);

  return (
    <>
      <Text modifiers={[...rowChrome(10), font({ textStyle: 'headline' })]}>Comments</Text>
      {missing.map(({ id, message }) => (
        <VStack key={'missing-' + id} alignment="leading" spacing={5} modifiers={rowChrome(10)}>
          <Text>Comment removed. Touch and hold your draft to copy it.</Text>
          <Text modifiers={[textSelection(true)]}>{message}</Text>
          <Button label="Dismiss" testID={'dismiss-comment-' + id}
            modifiers={[accessibilityLabel('Dismiss removed comment draft')]}
            onPress={() => setMissing(all => all.filter(item => item.id !== id))} />
        </VStack>
      ))}
      {!comments.length ? <Text modifiers={[...rowChrome(10), secondaryText]}>No comments yet</Text> : null}
      {comments.map(comment => {
        const { id, message, createdAt, mine } = comment;
        const author = authorName(comment);
        if (editing?.id === id) return (
          <CommentField key={id} large={large} accent={accent} editing={editing} onDraft={value => { draft.current = value; }}
            close={() => setEditing(undefined)} discussion={discussion} />
        );
        const body = (
          <VStack alignment="leading" spacing={5} modifiers={mine ? [] : rowChrome(10)}>
            <HStack>
              <Text modifiers={[font({ textStyle: 'subheadline', weight: 'semibold' })]}>{author}</Text>
              <Spacer />
              <Text modifiers={[font({ textStyle: 'caption' }), secondaryText]}>{commentAge(createdAt, now)}</Text>
            </HStack>
            <Text>{message}</Text>
          </VStack>
        );
        if (!mine) return <Fragment key={id}>{body}</Fragment>;
        return (
          <ContextMenu key={id} testID={'comment-' + id} modifiers={[...rowChrome(10),
            accessibilityLabel(author + ', ' + message + ', comment options')]}>
            <ContextMenu.Trigger>{body}</ContextMenu.Trigger>
            <ContextMenu.Items>
              <Button label="Edit" testID={'edit-comment-' + id}
                onPress={() => { draft.current = message; setEditing(comment); }}
                modifiers={[accessibilityLabel('Edit comment'), disabled(!!editing)]} />
              <Button label="Delete" role="destructive" testID={'delete-comment-' + id}
                onPress={() => void send({ kind: 'delete', id })}
                modifiers={[accessibilityLabel('Delete comment')]} />
            </ContextMenu.Items>
          </ContextMenu>
        );
      })}
      <CommentField large={large} accent={accent} discussion={discussion} />
    </>
  );
}
