import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import type { BoardSession, CommentChange } from '../../data/store/boardSession';
import type { Comment } from '../../model';
import type { TextState } from '../../ui/lineEdit';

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

export interface CommentFieldProps {
  discussion: Discussion;
  /** Large text (iOS lays the buttons out differently). */
  large?: boolean;
  /** The comment whose text is edited; without it the field is the composer. */
  editing?: Comment;
  close?: () => void;
  initial?: string;
  onDraft?: (value: string) => void;
  /** The board colour, for the send icon. */
  accent?: string;
}

/** What a comment field opens with. */
export const commentSeed = ({ discussion, editing, initial = '' }: CommentFieldProps) => editing?.message ?? discussion.draft.read() ?? initial;

/**
 * The composer, or the field of a comment being edited. `text` is the native field's (opened with
 * `seed`), `blur` ends its focus, `replace` mounts a new field in its place.
 */
export function useCommentField({ discussion, editing, close, onDraft }: CommentFieldProps, { seed, text, blur, replace }: {
  seed: string; text: TextState; blur(): void; replace(): void;
}) {
  const draft = editing ? undefined : discussion.draft;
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
    blur();
    if (editing) {
      if (message === editing.message || discussion.send({ kind: 'edit', id: editing.id, message })) close?.();
    } else {
      discussion.send({ kind: 'add', message });
    }
  }

  // A read-only board's composer takes no text it could never send.
  const locked = !editing && discussion.editable === false;
  const onTextChange = (value: string) => {
    if (draft) {
      if (!mounted.current) return;
      capture('event');
    } else {
      setEmpty(!value.trim());
      onDraft?.(value);
    }
  };
  return { blank: empty, locked, onTextChange, submit };
}

/** The Comments section: which comment is being edited, drafts of removed ones, and the time for their ages. */
export function useComments({ comments }: Discussion) {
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
  return {
    editing, missing, now,
    edit(comment: Comment) {
      draft.current = comment.message;
      setEditing(comment);
    },
    stopEditing: () => setEditing(undefined),
    onDraft: (value: string) => { draft.current = value; },
    dismiss: (id: string) => setMissing(all => all.filter(item => item.id !== id)),
  };
}
