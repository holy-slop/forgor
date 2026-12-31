import { useEffect, useState, useSyncExternalStore } from 'react';

import type { LocalMeta } from '../../data/local';
import type { BoardSession } from '../../data/store/boardSession';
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

/**
 * The draft and whether the sheet has been closed, outside React: a tap can come before the last
 * letters are rendered. The closing is seen in the same render as a deletion of the card, so the
 * sheet doesn't say that the card is gone on its way out.
 */
function createForm(base: CardDraft | undefined) {
  let now = { draft: base, closed: false };
  const listeners = new Set<() => void>();
  const set = (next: Partial<typeof now>) => {
    now = { ...now, ...next };
    listeners.forEach((listener) => listener());
  };
  return {
    base,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    snapshot: () => now,
    patch(change: Partial<CardDraft>) { if (now.draft) set({ draft: { ...now.draft, ...change } }); },
    close: () => set({ closed: true }),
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
  // It starts with the card as it is now: the dirty baseline.
  const [form] = useState(() => createForm(card && cardDraftOf(card)));
  const { draft, closed } = useSyncExternalStore(form.subscribe, form.snapshot);
  const { base, patch, close } = form;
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
    const { draft, closed } = form.snapshot();
    if (closed || !base || !draft) return;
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

  return {
    closed, columns, labels, archivable, unsent, recentLabels, patch, close, done, alert, removal,
    /** The card as the board has it. */
    card,
    accent: displayColor(board.color),
    /** What the form shows; undefined when the card is gone. */
    draft: missing ? undefined : draft,
    dirty: !missing && cardWrites(base, draft).length > 0,
    column: draft && columns.find((c) => c.id === draft.columnId),
    /** Undefined: the board has no Comments section. */
    discussion: comments ? discussion : undefined,
    remove(action: Removal) { if (!form.snapshot().closed) removal.ask(id, action); },
    /** The New Tag page's name, while it is open. */
    newLabel, setNewLabel,
    addLabel(labelId: string) {
      const { draft } = form.snapshot();
      if (draft) patch({ labelIds: [...draft.labelIds, labelId] });
    },
  };
}
