import {
  Button, ContextMenu, HStack, Image, Spacer, Text, TextField, type TextFieldRef, useNativeState, VStack,
} from '@expo/ui/swift-ui';
import {
  accessibilityLabel, buttonStyle, disabled, font, lineLimit, padding, textFieldStyle, textInputAutocapitalization,
  textSelection, tint,
} from '@expo/ui/swift-ui/modifiers';
import { Fragment, useCallback, useRef, useState } from 'react';

import { fieldFill, rowChrome, secondaryText } from '../../ui/theme';
import { commentAge } from './details';
import { authorName, commentSeed, useCommentField, useComments, type CommentFieldProps, type Discussion } from './useDiscussion';

export { authorName, useDiscussion } from './useDiscussion';

export function CommentField(props: CommentFieldProps) {
  const [revision, setRevision] = useState(0);
  const replace = useCallback(() => setRevision(previous => previous + 1), []);
  return <NativeCommentField key={revision} {...props} replace={replace} />;
}

function NativeCommentField({ replace, ...props }: CommentFieldProps & { replace: () => void }) {
  const { large, editing, close, accent } = props;
  const field = useRef<TextFieldRef>(null);
  const seed = commentSeed(props);
  const text = useNativeState(seed);
  const { blank, locked, onTextChange, submit } = useCommentField(props, {
    seed, text, replace,
    blur: () => void field.current?.blur().catch(() => {}),
  });

  // Like an iOS composer: a rounded, filled, growing field with a send icon at its trailing edge.
  // The icon fits beside the field at every text size; the edit row's text buttons stack below
  // it at large sizes.
  const stacked = large && !!editing;
  const fieldModifiers = [...(large ? [lineLimit(4)] : []), ...(locked ? [disabled(true)] : []), textFieldStyle('plain'),
    padding({ horizontal: 12, vertical: 8 }), fieldFill(18), textInputAutocapitalization('never'),
    accessibilityLabel(editing ? 'Edit comment' : 'Add Comment')];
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
  const { editing, missing, now, edit, stopEditing, onDraft, dismiss } = useComments(discussion);

  return (
    <>
      <Text modifiers={[...rowChrome(10), font({ textStyle: 'headline' })]}>Comments</Text>
      {missing.map(({ id, message }) => (
        <VStack key={'missing-' + id} alignment="leading" spacing={5} modifiers={rowChrome(10)}>
          <Text>Comment removed. Touch and hold your draft to copy it.</Text>
          <Text modifiers={[textSelection(true)]}>{message}</Text>
          <Button label="Dismiss" testID={'dismiss-comment-' + id}
            modifiers={[accessibilityLabel('Dismiss removed comment draft')]}
            onPress={() => dismiss(id)} />
        </VStack>
      ))}
      {!comments.length ? <Text modifiers={[...rowChrome(10), secondaryText]}>No comments yet</Text> : null}
      {comments.map(comment => {
        const { id, message, createdAt, mine } = comment;
        const author = authorName(comment);
        if (editing?.id === id) return (
          <CommentField key={id} large={large} accent={accent} editing={editing} onDraft={onDraft}
            close={stopEditing} discussion={discussion} />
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
                onPress={() => edit(comment)}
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
