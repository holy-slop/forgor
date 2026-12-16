import { Button, ContextMenu, HStack, ProgressView, Spacer, Text, TextField, type TextFieldRef, useNativeState, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityLabel, buttonStyle, disabled, font, padding, textFieldStyle, textInputAutocapitalization, textSelection,
} from '@expo/ui/swift-ui/modifiers';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { errorText } from '../../data/errorText';
import type { CommentChange, DeckBoardController, DeckComment } from '../../data/deck';
import { rowChrome, secondaryText } from '../../ui/theme';
import { commentAge } from './details';

export function useDiscussion(controller: DeckBoardController, id: number, notify: (message: string) => void) {
  const [comments, setComments] = useState<DeckComment[]>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const sending = useSyncExternalStore(controller.subscribe, () => controller.sendingComment(id));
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
      const result = await controller.listComments(id);
      if (current === request.current) {
        setComments([...result].reverse());
        setFailed(false);
      }
    } catch {
      if (current === request.current) setFailed(true);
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
      notify(change.kind === 'add' ? `This comment may already be posted. ${errorText(error)}`
        : 'Could not confirm the comment change. Refresh and try again.');
      return false;
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }
  return { comments, failed, reload, busy: busy || sending, send, draft };
}

type Discussion = ReturnType<typeof useDiscussion>;

type FieldProps = {
  discussion: Discussion; editing?: DeckComment; close?: () => void; initial?: string; onDraft?: (value: string) => void;
};

export function CommentField(props: FieldProps) {
  const [revision, setRevision] = useState(0);
  const replace = useCallback(() => setRevision(previous => previous + 1), []);
  return <NativeCommentField key={revision} {...props} replace={replace} />;
}

function NativeCommentField({ discussion, editing, close, initial = '', onDraft, replace }: FieldProps & { replace: () => void }) {
  const field = useRef<TextFieldRef>(null);
  const draft = editing ? undefined : discussion.draft;
  const seed = editing?.message ?? draft?.read() ?? initial;
  const text = useNativeState(seed);
  const [empty, setEmpty] = useState(!editing && !seed.trim());
  const observed = useRef(seed);
  const mounted = useRef(false);
  const lastEvent = useRef(seed);
  const awaitingEvent = useRef<string | null>(null);

  // The event payload can lag behind native typing. Sample the live binding
  // before accepting an external revision, on Send and at the commit boundary.
  const capture = useCallback(() => {
    const live = text.value;
    if (draft && live !== observed.current) {
      observed.current = live;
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
    const live = capture();
    if (draft && live !== draft.read()) return;
    const message = live.trim();
    if (!message) return;
    // Dismissal can remove the native field before blur completes.
    void field.current?.blur().catch(() => {});
    if (editing) {
      if (message === editing.message || await discussion.send({ kind: 'edit', id: editing.id, message })) close?.();
    } else {
      awaitingEvent.current = lastEvent.current === live ? null : live;
      await discussion.send({ kind: 'add', message });
    }
  }

  return (
    <HStack modifiers={[buttonStyle('borderless'), disabled(!!editing && discussion.busy),
      ...(editing ? rowChrome(10) : [padding({ horizontal: 16, vertical: 8 })])]}>
      <TextField ref={field} text={text} testID={editing ? 'edit-comment-field' : 'add-comment-field'}
        placeholder="Add a comment" axis="vertical" autoFocus={!!editing}
        modifiers={[textFieldStyle('roundedBorder'), textInputAutocapitalization('never'),
          accessibilityLabel(editing ? 'Edit comment' : 'Add a comment')]}
        onTextChange={value => {
          if (draft) {
            if (!mounted.current) return;
            const previous = observed.current;
            const live = capture();
            // An intermediate event proves a delete/retype even if the live
            // binding already reads the submitted string again. Exclude events
            // still catching up to the value sampled by Send.
            if (awaitingEvent.current !== null) {
              if (value === awaitingEvent.current || live !== awaitingEvent.current) awaitingEvent.current = null;
            } else if (value !== lastEvent.current && live === previous && live === draft.read()) {
              draft.write(live);
            }
            lastEvent.current = value;
          } else {
            setEmpty(!value.trim());
            onDraft?.(value);
          }
        }} />
      {editing ? <Button testID="cancel-comment" label="Cancel" onPress={close}
        modifiers={[accessibilityLabel('Cancel comment edit')]} /> : null}
      {!editing && discussion.busy ? <ProgressView modifiers={[accessibilityLabel('Saving comment')]} /> : null}
      <Button testID={editing ? 'save-comment' : 'send-comment'} label={editing ? 'Save' : 'Send'}
        modifiers={[disabled(empty || discussion.busy), accessibilityLabel(editing ? 'Save comment' : 'Send comment')]}
        onPress={() => void submit()} />
    </HStack>
  );
}

export function Comments({ discussion }: { discussion: Discussion }) {
  const { comments, failed, reload, busy, send } = discussion;
  const [editing, setEditing] = useState<DeckComment>();
  const draft = useRef('');
  const [missing, setMissing] = useState<{ id: number; message: string }[]>([]);
  useEffect(() => {
    if (!editing || !comments || comments.some(c => c.id === editing.id)) return;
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
      {failed ? (
        <Button label="Couldn’t load comments. Retry" testID="retry-comments" onPress={reload}
          modifiers={[...rowChrome(10), accessibilityLabel('Retry loading comments')]} />
      ) : !comments?.length ? (
        <Text modifiers={[...rowChrome(10), secondaryText]}>{comments ? 'No comments yet' : 'Loading…'}</Text>
      ) : null}
      {comments?.map(comment => {
        const { id, authorDisplayName, created, message, isOwn } = comment;
        if (editing?.id === id) return (
          <CommentField key={id} editing={editing} onDraft={value => { draft.current = value; }}
            close={() => setEditing(undefined)} discussion={discussion} />
        );
        const body = (
          <VStack key={id} alignment="leading" spacing={5} modifiers={isOwn ? [] : rowChrome(10)}>
            <HStack>
              <Text modifiers={[font({ textStyle: 'subheadline', weight: 'semibold' })]}>{authorDisplayName}</Text>
              <Spacer />
              <Text modifiers={[font({ textStyle: 'caption' }), secondaryText]}>{commentAge(created, now)}</Text>
            </HStack>
            <Text>{message}</Text>
          </VStack>
        );
        if (!isOwn) return body;
        return (
          <ContextMenu key={id} testID={'comment-' + id} modifiers={[...rowChrome(10),
            accessibilityLabel(authorDisplayName + ', ' + message + ', comment options')]}>
            <ContextMenu.Trigger>{body}</ContextMenu.Trigger>
            <ContextMenu.Items>
              <Button label="Edit" testID={'edit-comment-' + id} onPress={() => { draft.current = message; setEditing(comment); }}
                modifiers={[accessibilityLabel('Edit comment'), disabled(busy || !!editing)]} />
              <Button label="Delete" role="destructive" testID={'delete-comment-' + id}
                onPress={() => void send({ kind: 'delete', id })}
                modifiers={[accessibilityLabel('Delete comment'), disabled(busy)]} />
            </ContextMenu.Items>
          </ContextMenu>
        );
      })}
    </>
  );
}
