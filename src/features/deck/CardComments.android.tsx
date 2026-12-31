import { BasicTextField, Box, Column, Row, Spacer, Text, TextButton, type TextFieldRef, useNativeState } from '@expo/ui/jetpack-compose';
import {
  background, clip, combinedClickable, defaultMinSize, fillMaxWidth, padding, semantics, Shapes, testID, weight,
} from '@expo/ui/jetpack-compose/modifiers';
import { useCallback, useRef, useState } from 'react';

import { followTap, keepVisible, spoken, spokenActions, unspoken } from '../../../modules/forgor-compose';
import type { Comment } from '../../model';
import { copyText } from '../../platform/clipboard';
import { BarButton } from '../../ui/components/BarButton';
import { FieldPlaceholder } from '../../ui/components/FieldPlaceholder';
import { Menu, MenuItem } from '../../ui/components/Menu';
import { ROW_SIDE_INSET, rowChrome, TITLE_TEXT, TOUCH, useColors } from '../../ui/theme';
import { commentAge } from './details';
import { authorName, commentSeed, useCommentField, useComments, type CommentFieldProps, type Discussion } from './useDiscussion';

export { authorName, useDiscussion } from './useDiscussion';

/** The composer, or the text of a comment being edited with Cancel and Save. */
export function CommentField(props: CommentFieldProps) {
  const [revision, setRevision] = useState(0);
  const replace = useCallback(() => setRevision(previous => previous + 1), []);
  return <NativeCommentField key={revision} {...props} replace={replace} />;
}

function NativeCommentField({ replace, ...props }: CommentFieldProps & { replace: () => void }) {
  const { editing, close, accent } = props;
  const { onSurface, primary, surfaceContainer } = useColors();
  const field = useRef<TextFieldRef>(null);
  const [seed] = useState(() => commentSeed(props));
  const text = useNativeState(seed);
  const selection = useNativeState({ start: seed.length, end: seed.length });
  const { blank, locked, onTextChange, submit } = useCommentField(props, {
    seed, text, replace,
    blur: () => { field.current?.blur().catch(() => {}); },
  });
  const label = editing ? 'Edit comment' : 'Add Comment';
  const input = (
    <Box modifiers={[
      followTap(), clip(Shapes.RoundedCorner(24)), background(surfaceContainer), fillMaxWidth(), defaultMinSize({ minHeight: TOUCH }),
      padding(ROW_SIDE_INSET, 12, ROW_SIDE_INSET, 12),
    ]}>
      <BasicTextField ref={field} value={text} selection={selection} autoFocus={!!editing} enabled={!locked} cursorColor={accent ?? primary}
        textStyle={{ ...TITLE_TEXT, color: onSurface }} keyboardOptions={{ capitalization: 'none' }} onValueChange={onTextChange}
        modifiers={[testID(editing ? 'edit-comment-field' : 'add-comment-field'), semantics({ contentDescription: label }), fillMaxWidth()]}>
        <FieldPlaceholder>{editing ? 'Comment' : label}</FieldPlaceholder>
      </BasicTextField>
    </Box>
  );
  if (!editing) return (
    // Send stays beside the last line, where the cursor usually is.
    <Row verticalAlignment="bottom" modifiers={[testID('comment-composer'), fillMaxWidth(), padding(12, 8, 4, 12)]}>
      <Box modifiers={[weight(1)]}>{input}</Box>
      <BarButton testID="send-comment" icon="arrow.up.circle.fill" size={32} label="Send" tint={accent} enabled={!blank && !locked} onPress={submit} />
    </Row>
  );
  return (
    <Column modifiers={[fillMaxWidth(), padding(12, 8, 12, 0)]}>
      {input}
      {/* These, not the field: a long text would be shown from its top. */}
      <Row modifiers={[keepVisible(true), fillMaxWidth()]}>
        <Spacer modifiers={[weight(1)]} />
        <TextButton onClick={() => close?.()} modifiers={[testID('cancel-comment'), semantics({ contentDescription: 'Cancel comment edit' })]}>
          <Text modifiers={[unspoken()]}>Cancel</Text>
        </TextButton>
        <TextButton enabled={!blank} onClick={submit} modifiers={[testID('save-comment'), semantics({ contentDescription: 'Save comment' })]}>
          <Text style={{ typography: 'labelLarge', fontWeight: 'bold' }} modifiers={[unspoken()]}>Save</Text>
        </TextButton>
      </Row>
    </Column>
  );
}

function CommentRow({ comment, now, canEdit, onEdit, onDelete }: {
  comment: Comment; now: number;
  /** No other comment is being edited. */
  canEdit: boolean;
  onEdit(): void; onDelete(): void;
}) {
  const { onSurface, onSurfaceVariant } = useColors();
  const { id, message, createdAt, mine } = comment;
  const author = authorName(comment);
  const row = (open?: () => void) => (
    <Column verticalArrangement={{ spacedBy: 4 }} modifiers={[
      testID('comment-' + id),
      ...(open ? [
        semantics({ contentDescription: `${author}, ${message}, comment options` }), spoken({ state: commentAge(createdAt, now) }), combinedClickable({ onLongClick: open }),
        spokenActions([...(canEdit ? [{ label: 'Edit comment', onPress: onEdit }] : []), { label: 'Delete comment', onPress: onDelete }]),
        unspoken(),
      ] : []),
      ...rowChrome(10),
    ]}>
      <Row verticalAlignment="center" horizontalArrangement={{ spacedBy: 12 }} modifiers={[fillMaxWidth()]}>
        <Text color={onSurface} style={{ typography: 'labelLarge' }} modifiers={[weight(1)]}>{author}</Text>
        <Text color={onSurfaceVariant} style={{ typography: 'bodySmall' }}>{commentAge(createdAt, now)}</Text>
      </Row>
      <Text color={onSurface} style={{ typography: 'bodyLarge' }}>{message}</Text>
    </Column>
  );
  if (!mine) return row();
  return (
    <Menu trigger={row}>
      <MenuItem label="Edit" testID={'edit-comment-' + id} icon="pencil" accessibilityLabel="Edit comment" disabled={!canEdit} onPress={onEdit} />
      <MenuItem label="Delete" testID={'delete-comment-' + id} icon="trash" accessibilityLabel="Delete comment" role="destructive" onPress={onDelete} />
    </Menu>
  );
}

/** The rows of the Comments section, oldest first, then the composer. My own have a menu on a long press. */
export function Comments({ discussion, accent }: { discussion: Discussion; accent?: string }) {
  const { comments, send } = discussion;
  const { onSurface, onSurfaceVariant } = useColors();
  const { editing, missing, now, edit, stopEditing, onDraft, dismiss } = useComments(discussion);
  return (
    <>
      {/* One child however many there are: the composer would lose the focus when a comment arrives. */}
      <Column modifiers={[fillMaxWidth(), padding(0, 4, 0, 0)]}>
        {missing.map(({ id, message }) => (
          <Column key={'missing-' + id} modifiers={[fillMaxWidth(), padding(0, 8, 0, 0)]}>
            <Text color={onSurfaceVariant} style={{ typography: 'bodyMedium' }} modifiers={[padding(ROW_SIDE_INSET, 0, ROW_SIDE_INSET, 0)]}>
              This comment was removed while you edited it. Your text:
            </Text>
            <Text color={onSurface} style={{ typography: 'bodyLarge' }} modifiers={[padding(ROW_SIDE_INSET, 4, ROW_SIDE_INSET, 0)]}>{message}</Text>
            <Row modifiers={[padding(4, 0, 4, 0)]}>
              <TextButton onClick={() => void copyText(message)} modifiers={[testID('copy-comment-' + id), semantics({ contentDescription: 'Copy removed comment draft' })]}>
                <Text modifiers={[unspoken()]}>Copy</Text>
              </TextButton>
              <TextButton onClick={() => dismiss(id)} modifiers={[testID('dismiss-comment-' + id), semantics({ contentDescription: 'Dismiss removed comment draft' })]}>
                <Text modifiers={[unspoken()]}>Dismiss</Text>
              </TextButton>
            </Row>
          </Column>
        ))}
        {comments.length ? null : <Text color={onSurfaceVariant} style={{ typography: 'bodyMedium' }} modifiers={rowChrome(10)}>No comments yet</Text>}
        {comments.map(comment => editing?.id === comment.id ? (
          <CommentField key={comment.id} accent={accent} editing={editing} onDraft={onDraft} close={stopEditing} discussion={discussion} />
        ) : (
          <CommentRow key={comment.id} comment={comment} now={now} canEdit={!editing} onEdit={() => edit(comment)}
            onDelete={() => { send({ kind: 'delete', id: comment.id }); }} />
        ))}
      </Column>
      <CommentField accent={accent} discussion={discussion} />
    </>
  );
}
