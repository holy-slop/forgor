import {
  Button, ContextMenu, HStack, Image, ProgressView, Spacer, Text, TextField, type TextFieldRef, useNativeState, VStack,
} from '@expo/ui/swift-ui';
import {
  accessibilityLabel, buttonStyle, disabled, font, lineLimit, padding, textFieldStyle, textInputAutocapitalization,
  textSelection, tint,
} from '@expo/ui/swift-ui/modifiers';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { errorCategory, errorText } from '../../data/errorText';
import type { CommentChange, CommentRow, DeckBoardController, DeckComment, QueuedComment } from '../../data/deck';
import { fieldFill, rowChrome, secondaryText } from '../../ui/theme';
import { commentAge } from './details';

/**
 * The card's comments as shown (the last listing with queued changes on top: `commentView`), the
 * composer's draft and sending. A comment change is queued (`writeComment`) and sent in turn; the
 * listing is read again afterwards.
 */
export function useDiscussion(controller: DeckBoardController, id: number, notify: (message: string) => void) {
  const view = useSyncExternalStore(controller.subscribe, () => controller.commentView(id));
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const draft = useMemo(() => ({
    read: () => controller.commentDraft(id),
    write: (value: string) => controller.setCommentDraft(id, value),
    subscribe: (changed: () => void) => controller.onCommentDraft(id, changed),
  }), [controller, id]);
  const writing = useRef(false);
  const request = useRef(0);

  const reload = useCallback(async () => {
    const current = ++request.current;
    try {
      await controller.listComments(id);
      if (current === request.current) setFailed(false);
    } catch (err) {
      // Offline is silent: the cached comments (or "Loading…") stay until a later read works.
      if (current === request.current) setFailed(errorCategory(err) !== 'offline');
    }
  }, [controller, id]);

  useEffect(() => { void Promise.resolve().then(reload); }, [reload]);

  async function send(change: CommentChange) {
    if (writing.current) return false;
    writing.current = true;
    setBusy(true);
    try {
      const saved = await controller.writeComment(id, change);
      await reload();
      return saved;
    } catch (error) {
      // Nothing was queued (a send's own failures show on its row). Offline is silent.
      if (errorCategory(error) !== 'offline') notify(`Couldn’t save the comment. ${errorText(error)}`);
      return false;
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }
  const retry = useCallback((opId: string) => controller.retryOp(opId), [controller]);
  const discard = useCallback((opId: string) => controller.discardOp(opId), [controller]);
  return { comments: view.listed || view.rows.length ? view.rows : undefined, failed, reload, busy, send, draft, retry, discard };
}

type Discussion = ReturnType<typeof useDiscussion>;

type FieldProps = {
  discussion: Discussion; large?: boolean; editing?: DeckComment; close?: () => void; initial?: string; onDraft?: (value: string) => void;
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

  async function submit() {
    if (discussion.busy) return;
    if (draft && !mounted.current) return;
    const live = capture('send');
    if (draft && live !== draft.read()) return;
    const message = live.trim();
    if (!message) return;
    // Dismissal can remove the native field before blur completes.
    void field.current?.blur().catch(() => {});
    if (editing) {
      if (message === editing.message || await discussion.send({ kind: 'edit', id: editing.id, message, base: editing.message })) close?.();
    } else {
      await discussion.send({ kind: 'add', message });
    }
  }

  // Like an iOS composer: a rounded, filled, growing field with a send icon at its trailing edge.
  // The icon fits beside the field at every text size; the edit row's text buttons stack below
  // it at large sizes.
  const stacked = large && !!editing;
  const blank = empty || discussion.busy;
  const fieldModifiers = [...(large ? [lineLimit(4)] : []), textFieldStyle('plain'),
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
      {discussion.busy ? <ProgressView modifiers={[accessibilityLabel('Saving comment')]} /> : null}
      <Button testID="send-comment" onPress={() => void submit()}
        modifiers={[...(accent ? [tint(accent)] : []), disabled(blank), accessibilityLabel('Send')]}>
        <Image systemName="arrow.up.circle.fill" size={30} />
      </Button>
    </HStack>
  );
  const Layout = stacked ? VStack : HStack;
  return (
    <Layout spacing={8} modifiers={[buttonStyle('borderless'), disabled(discussion.busy), ...rowChrome(10)]}>
      {input}
      <HStack spacing={16}>
        {stacked ? <Spacer /> : null}
        <Button testID="cancel-comment" label="Cancel" onPress={close}
          modifiers={[accessibilityLabel('Cancel comment edit')]} />
        <Button testID="save-comment" label="Save"
          modifiers={[disabled(blank), accessibilityLabel('Save comment')]}
          onPress={() => void submit()} />
      </HStack>
    </Layout>
  );
}

/**
 * A queued change's state under its comment: "Waiting to send" (also while it waits on a conflict),
 * or the server's refusal with Retry and Discard (each borderless: they share the row).
 */
function QueuedState({ queued, discussion }: { queued: QueuedComment; discussion: Discussion }) {
  const caption = [font({ textStyle: 'caption' }), secondaryText];
  if (queued.state !== 'refused') return <Text modifiers={caption}>Waiting to send</Text>;
  return (
    <VStack alignment="leading" spacing={5}>
      <Text modifiers={caption}>{queued.reason}</Text>
      <HStack spacing={16}>
        <Button label="Retry" testID={'retry-comment-' + queued.opId} onPress={() => discussion.retry(queued.opId)}
          modifiers={[buttonStyle('borderless'), accessibilityLabel('Send comment again')]} />
        <Button label="Discard" testID={'discard-comment-' + queued.opId} onPress={() => discussion.discard(queued.opId)}
          modifiers={[buttonStyle('borderless'), accessibilityLabel('Discard unsent comment change')]} />
        <Spacer />
      </HStack>
    </VStack>
  );
}

/** The Comments section's rows; the composer is its last row, at every text size. */
export function Comments({ discussion, large, accent }: { discussion: Discussion; large?: boolean; accent?: string }) {
  const { comments, failed, reload, busy, send } = discussion;
  const [editing, setEditing] = useState<DeckComment>();
  const draft = useRef('');
  const [missing, setMissing] = useState<{ id: number; message: string }[]>([]);
  useEffect(() => {
    if (!editing || !comments || comments.some(row => row.comment?.id === editing.id)) return;
    const message = draft.current;
    setMissing(previous => [...previous, { id: editing.id, message }]);
    setEditing(undefined);
  }, [comments, editing]);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);

  // A comment not posted yet: its text, and its state instead of an author and age.
  const unposted = (row: CommentRow) => (
    <VStack key={row.key} alignment="leading" spacing={5} modifiers={rowChrome(10)}>
      <Text modifiers={[textSelection(true)]}>{row.message}</Text>
      {row.queued ? <QueuedState queued={row.queued} discussion={discussion} /> : null}
    </VStack>
  );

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
      {failed && !comments ? (
        <Button label="Couldn’t load comments. Retry" testID="retry-comments" onPress={reload}
          modifiers={[...rowChrome(10), accessibilityLabel('Retry loading comments')]} />
      ) : !comments?.length ? (
        <Text modifiers={[...rowChrome(10), secondaryText]}>{comments ? 'No comments yet' : 'Loading…'}</Text>
      ) : null}
      {comments?.map(row => {
        const comment = row.comment;
        if (!comment) return unposted(row);
        const { id, authorDisplayName, created, isOwn } = comment;
        const { message, queued } = row;
        if (editing?.id === id) return (
          <CommentField key={row.key} large={large} accent={accent} editing={editing} onDraft={value => { draft.current = value; }}
            close={() => setEditing(undefined)} discussion={discussion} />
        );
        const body = (
          <VStack alignment="leading" spacing={5} modifiers={isOwn ? [] : rowChrome(10)}>
            <HStack>
              <Text modifiers={[font({ textStyle: 'subheadline', weight: 'semibold' })]}>{authorDisplayName}</Text>
              <Spacer />
              <Text modifiers={[font({ textStyle: 'caption' }), secondaryText]}>{commentAge(created, now)}</Text>
            </HStack>
            <Text>{message}</Text>
            {queued?.state === 'refused' ? null : queued ? <QueuedState queued={queued} discussion={discussion} /> : null}
          </VStack>
        );
        // A refused change gets its own row below (its buttons can't sit in the context menu's trigger).
        const refused = queued?.state === 'refused' ? (
          <VStack alignment="leading" modifiers={rowChrome(10)}>
            <QueuedState queued={queued} discussion={discussion} />
          </VStack>
        ) : null;
        if (!isOwn) return <Fragment key={row.key}>{body}{refused}</Fragment>;
        return (
          <Fragment key={row.key}>
            <ContextMenu testID={'comment-' + id} modifiers={[...rowChrome(10),
              accessibilityLabel(authorDisplayName + ', ' + message + ', comment options')]}>
              <ContextMenu.Trigger>{body}</ContextMenu.Trigger>
              <ContextMenu.Items>
                <Button label="Edit" testID={'edit-comment-' + id}
                  onPress={() => { draft.current = message; setEditing({ ...comment, message }); }}
                  modifiers={[accessibilityLabel('Edit comment'), disabled(busy || !!editing)]} />
                <Button label="Delete" role="destructive" testID={'delete-comment-' + id}
                  onPress={() => void send({ kind: 'delete', id })}
                  modifiers={[accessibilityLabel('Delete comment'), disabled(busy)]} />
              </ContextMenu.Items>
            </ContextMenu>
            {refused}
          </Fragment>
        );
      })}
      <CommentField large={large} accent={accent} discussion={discussion} />
    </>
  );
}
