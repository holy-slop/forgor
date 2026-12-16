import { Button, ContextMenu, HStack, Spacer, Text, TextField, useNativeState, VStack } from '@expo/ui/swift-ui';
import {
  accessibilityLabel, buttonStyle, disabled, font, padding, textFieldStyle,
} from '@expo/ui/swift-ui/modifiers';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { CommentChange, DeckBoardController, DeckComment } from '../../data/deck';
import { rowChrome, secondaryText } from '../../ui/theme';
import { commentAge } from './details';
import { replaceText } from './nativeText';

export function useDiscussion(controller: DeckBoardController, id: number) {
  const [comments, setComments] = useState<DeckComment[]>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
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
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }
  return { comments, failed, reload, busy, send };
}

type Discussion = ReturnType<typeof useDiscussion>;

export function CommentField({ discussion, editing, close }: {
  discussion: Discussion; editing?: DeckComment; close?: () => void;
}) {
  const text = useNativeState(editing?.message ?? '');
  const [empty, setEmpty] = useState(!editing);
  async function submit() {
    const message = text.value.trim();
    if (!message) return;
    if (editing) {
      if (message === editing.message || await discussion.send({ kind: 'edit', id: editing.id, message })) close?.();
    } else if (await discussion.send({ kind: 'add', message })) {
      replaceText(text, '');
      setEmpty(true);
    }
  }

  return (
    <HStack modifiers={[buttonStyle('borderless'), disabled(discussion.busy),
      ...(editing ? rowChrome(10) : [padding({ horizontal: 16, vertical: 8 })])]}>
      <TextField text={text} testID={editing ? 'edit-comment-field' : 'add-comment-field'}
        placeholder="Add a comment" axis="vertical" autoFocus={!!editing}
        modifiers={[textFieldStyle('roundedBorder'), accessibilityLabel(editing ? 'Edit comment' : 'Add a comment')]}
        onTextChange={value => setEmpty(!value.trim())} />
      {editing ? <Button testID="cancel-comment" label="Cancel" onPress={close}
        modifiers={[accessibilityLabel('Cancel comment edit')]} /> : null}
      <Button testID={editing ? 'save-comment' : 'send-comment'} label={editing ? 'Save' : 'Send'}
        modifiers={[disabled(empty), accessibilityLabel(editing ? 'Save comment' : 'Send comment')]}
        onPress={() => void submit()} />
    </HStack>
  );
}

export function Comments({ discussion }: { discussion: Discussion }) {
  const { comments, failed, reload, busy, send } = discussion;
  const [editing, setEditing] = useState<DeckComment>();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);

  return (
    <>
      <Text modifiers={[...rowChrome(10), font({ textStyle: 'headline' })]}>Comments</Text>
      {failed ? (
        <Button label="Couldn’t load comments. Retry" testID="retry-comments" onPress={reload}
          modifiers={[...rowChrome(10), accessibilityLabel('Retry loading comments')]} />
      ) : !comments?.length ? (
        <Text modifiers={[...rowChrome(10), secondaryText]}>{comments ? 'No comments yet' : 'Loading…'}</Text>
      ) : null}
      {comments?.map(comment => {
        const { id, authorDisplayName, created, message, isOwn } = comment;
        if (editing?.id === id) return (
          <CommentField key={id} editing={editing} close={() => setEditing(undefined)} discussion={discussion} />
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
              <Button label="Edit" testID={'edit-comment-' + id} onPress={() => setEditing(comment)}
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
