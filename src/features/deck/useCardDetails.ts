import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import type { LocalMeta } from '../../data/local';
import type { BoardSession } from '../../data/store/boardSession';
import { findTag } from '../../model';
import { useWorkspace } from '../../ui/WorkspaceContext';
import { displayColor } from './board';
import { cardDraftOf, cardWrites, labelTitles, type CardDraft } from './details';
import type { Removal } from './useRemoval';
import { useCardRemoval } from './useCardRemoval';
import { useDeckNotices } from './useDeckNotices';
import { useDiscussion } from './useDiscussion';

export interface CardDetailsProps {
  session: BoardSession;
  cardId: string | null;
  /** The sheet has gone (after Done, Cancel, Archive or Delete). */
  onClose(): void;
  /** Where recently used labels are kept; without it the options rank by use only. */
  meta?: LocalMeta;
}

/** The account's recently used labels, loaded once per `meta`; empty until (or if never) loaded. */
function useRecentLabels(meta: LocalMeta | undefined): string[] {
  const [recent, setRecent] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    meta?.getRecentLabels().then((titles) => { if (live) setRecent(titles); }, () => {});
    return () => { live = false; };
  }, [meta]);
  return recent;
}

/** Whether the sheet has been closed: Done, Archive and Delete work once. */
function createExit() {
  let closed = false;
  const listeners = new Set<() => void>();
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    isClosed: () => closed,
    close() {
      closed = true;
      listeners.forEach((listener) => listener());
    },
  };
}

/**
 * One opening of a card's details sheet. Edits to the title, description, due date, labels, done
 * state and column are a draft until Done, which writes only what changed (`cardWrites`), fields
 * first and the move last. Comments are not part of the draft: Send writes them at once. Archive and
 * Delete act after their alert (`useCardRemoval`) and close the sheet without applying the draft.
 * While open, the card's comments are watched (read every pass).
 */
export function useCardDetails({ session, id, meta }: { session: BoardSession; id: string; meta?: LocalMeta }) {
  const { board, columns, labels, archivable } = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const card = session.card(id);
  // What the sheet opened with: the dirty baseline.
  const [base] = useState<CardDraft | undefined>(() => card && cardDraftOf(card));
  const [draft, setDraft] = useState(base);
  // The draft as of the last event. Done can come before the last letters have been rendered.
  const latest = useRef(base);
  const patch = (change: Partial<CardDraft>) => {
    latest.current = latest.current && { ...latest.current, ...change };
    setDraft(latest.current);
  };
  // As a store, like the board: when a removal closes the sheet, no render sees only that the card is gone.
  const [exit] = useState(createExit);
  const closed = useSyncExternalStore(exit.subscribe, exit.isClosed);
  const { close } = exit;
  const [newLabel, setNewLabel] = useState<string>();
  const { alert } = useDeckNotices(session);
  // Archive and Delete close the sheet without applying the draft: the card is gone (or archived),
  // so nothing may be written to it afterwards.
  const removal = useCardRemoval(session, close);
  const discussion = useDiscussion(session, id);
  const workspace = useWorkspace();
  // Comments don't move the board's change token: an open card has its own read every pass, until
  // the sheet closes (Done, Cancel, Archive or Delete) or leaves.
  useEffect(() => (closed ? undefined : workspace.watchComments(id)), [workspace, id, closed]);
  // A backend that cannot store comments hides the section; the comments stay on the device.
  const comments = useSyncExternalStore(workspace.subscribeStatus, () => workspace.boardSupports(session.boardId).comments);
  const recentLabels = useRecentLabels(meta);
  const unsent = useSyncExternalStore(session.subscribe, () => session.commentDraft(id));

  const missing = !card || !draft || !base;

  function done() {
    const draft = latest.current;
    if (exit.isClosed() || !base || !draft) return;
    const writes = cardWrites(base, draft);
    for (const write of writes) {
      switch (write.kind) {
        case 'fields': session.updateCard(id, write.patch); break;
        case 'description': session.updateCard(id, { description: write.markdown }); break;
        case 'label':
          if (write.on) session.assignLabel(id, write.labelId);
          else session.unassignLabel(id, write.labelId);
          break;
        case 'done': session.setDone(id, write.done); break;
        case 'move': session.moveCardToColumnEnd(id, write.columnId); break;
      }
    }
    // Recency, like tags: the labels newly applied in this edit.
    const added = writes.flatMap((write) => write.kind === 'label' && write.on ? labelTitles(labels, [write.labelId]) : []);
    if (added.length) meta?.noteLabelsUsed(added).catch(() => {});
    close();
  }

  const isDirty = () => !missing && cardWrites(base, latest.current ?? draft).length > 0;
  const addLabel = (labelId: string) => {
    const { labelIds } = latest.current ?? {};
    if (labelIds && !labelIds.includes(labelId)) patch({ labelIds: [...labelIds, labelId] });
  };

  // The new tag whose New Tag page is open, then those waiting for theirs. The next one may be typed before the
  // first one's page is open, and several can be pasted at once. The sheet stays for them, also when Done or
  // Cancel was tapped before Return was heard.
  const newLabels = useRef<string[]>([]);

  return {
    closed, columns, labels, archivable, unsent, recentLabels, patch, close, alert, removal,
    done() { if (!newLabels.current.length) done(); },
    /** A confirmed Discard goes for the new tags too. */
    cancel(isDiscarded = false) {
      if (isDiscarded || isDirty()) {
        newLabels.current = [];
        setNewLabel(undefined);
        close();
      } else if (!newLabels.current.length) close();
    },
    /** The card as the board has it. */
    card,
    accent: displayColor(board.color),
    /** What the form shows; undefined when the card is gone. */
    draft: missing ? undefined : draft,
    dirty: !missing && cardWrites(base, draft).length > 0,
    /** The draft's label ids as of the last event, for an edit that builds on them. */
    latestLabels: () => latest.current?.labelIds ?? [],
    /** As of the last event, which may not have been drawn yet. */
    isDirty,
    column: draft && columns.find((c) => c.id === draft.columnId),
    /** Undefined: the board has no Comments section. */
    discussion: comments ? discussion : undefined,
    remove(action: Removal) { if (!exit.isClosed()) removal.ask(id, action); },
    /** The New Tag page's name, while it is open. */
    newLabel, addLabel,
    /** A new tag: it gets its New Tag page once those before it are done. */
    createLabel(name: string) {
      if (findTag(newLabels.current, name)) return;
      newLabels.current.push(name);
      if (newLabels.current.length === 1) setNewLabel(name);
    },
    /** The page of this tag is done. It can be told more than once: it takes taps until it has slid away. */
    closeNewLabel(name: string) {
      if (newLabels.current[0] !== name) return;
      newLabels.current.shift();
      setNewLabel(undefined);
    },
    /** The page has gone: the next one. */
    nextLabel() {
      if (newLabels.current.length) setNewLabel(newLabels.current[0]);
    },
  };
}
