import {
  Button, HStack, Section, Spacer, Text, TextField, type TextFieldRef, useNativeState, VStack,
} from '@expo/ui/swift-ui';
import {
  accessibilityLabel, buttonStyle, foregroundStyle, lineLimit, padding, textFieldStyle, textInputAutocapitalization,
  textSelection,
} from '@expo/ui/swift-ui/modifiers';
import { useWindowDimensions } from 'react-native';
import { copyText } from '../../platform/clipboard';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import type { LocalMeta } from '../../data/local';
import type { BoardSession } from '../../data/store/boardSession';
import { Badge } from '../../ui/components/Badge';
import { DetailsSheetFrame } from '../../ui/details/DetailsSheetFrame';
import { PickerRow } from '../../ui/details/PickerRow';
import { useReturnKey } from '../../ui/returnKey';
import { rowChrome, rowHitShape } from '../../ui/theme';
import { useWorkspace } from '../../ui/WorkspaceContext';
import { DueDatePicker } from '../tasks/details/DueDatePicker';
import { CompletionCircle } from '../tasks/TaskRowControls';
import { displayColor, hasDoneColumn } from './board';
import { Comments, useDiscussion } from './CardComments';
import { CardDescriptionField } from './CardDescriptionField';
import { CardLabels, NewLabelSheet } from './CardLabels';
import { cardDraftOf, cardDueToPicker, cardWrites, labelTitles, pickerToCardDue, type CardDraft } from './details';
import { type Removal, useCardRemoval } from './useCardRemoval';
import { useDeckNotices } from './useDeckNotices';

interface SheetProps {
  session: BoardSession;
  cardId: string | null;
  /** The sheet has gone (after Done, Cancel, Archive or Delete). */
  onClose(): void;
  /** Where recently used labels are kept; without it the options rank by use only. */
  meta?: LocalMeta;
}

/**
 * A card's details, in the same sheet as a task's. Edits to the title,
 * description, due date, labels, done state and column are a draft until Done, which writes only
 * what changed (`cardWrites`), fields first and the move last. Cancel discards the draft (asking
 * first when there are changes). Comments are not part of the draft: Send writes them at once.
 * Archive (only while the board is `archivable`) and Delete, with the Column row as the Columns
 * view's rows have no commands, act after their alert (`useCardRemoval`) and close the sheet
 * without applying the draft. While open, the card's comments are watched (read every pass); a
 * board whose backend cannot store comments has no Comments section.
 */
export function CardDetailsSheet({ session, cardId, onClose, meta }: SheetProps) {
  return cardId === null ? null : (
    <Presentation key={session.boardId + ':' + cardId} session={session} id={cardId} onClose={onClose}
      meta={meta} />
  );
}

/** A command row of the Column section: the Column row's badge, then the label. */
function ActionRow({ label, spoken, icon, color, testID, destructive = false, onPress }: {
  label: string; spoken: string; icon: string; color: string; testID: string; destructive?: boolean; onPress(): void;
}) {
  return (
    <Button testID={testID} role={destructive ? 'destructive' : undefined} onPress={onPress}
      modifiers={[...rowChrome(10), buttonStyle('plain'), accessibilityLabel(spoken)]}>
      <HStack spacing={12} modifiers={[rowHitShape()]}>
        <Badge icon={icon} color={color} size={30} glyphSize={17} />
        <Text modifiers={[foregroundStyle(destructive ? color : 'primary')]}>{label}</Text>
        <Spacer />
      </HStack>
    </Button>
  );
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

function Presentation({ session, id, onClose, meta }: {
  session: BoardSession; id: string; onClose(): void; meta?: LocalMeta;
}) {
  const { board, columns, labels, archivable } = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const card = session.card(id);
  const accent = displayColor(board.color);
  const large = useWindowDimensions().fontScale >= 1.35;
  const [presented, setPresented] = useState(true);
  // What the sheet opened with: the dirty baseline, and the text a description draft started from.
  const [base] = useState<CardDraft | undefined>(() => card && cardDraftOf(card));
  const [draft, setDraft] = useState<CardDraft | undefined>(base);
  const [newLabel, setNewLabel] = useState<string>();
  // The ref guards repeated presses; the state is for rendering.
  const closing = useRef(false);
  const [closed, setClosed] = useState(false);
  const { alert } = useDeckNotices(session);
  // Archive and Delete close the sheet without applying the draft: the card is gone (or archived),
  // so nothing may be written to it afterwards.
  const removal = useCardRemoval(session, () => close());
  const discussion = useDiscussion(session, id);
  const workspace = useWorkspace();
  // Comments don't move the board's change token: an open card has its own read every pass, until
  // the sheet closes (Done, Cancel, Archive or Delete) or leaves.
  useEffect(() => (closed ? undefined : workspace.watchComments(id)), [workspace, id, closed]);
  // A backend that cannot store comments hides the section; the comments stay on the device.
  const comments = useSyncExternalStore(workspace.subscribeStatus, () => workspace.boardSupports(session.boardId).comments);
  const recentLabels = useRecentLabels(meta);
  // A description kept from an earlier edit that was not saved: Resume or Discard. Drafts are not
  // part of the board snapshot, so the sheet reads them as their own subscription.
  const kept = useSyncExternalStore(session.subscribe, () => session.descriptionDraft(id)?.markdown);
  const unsent = useSyncExternalStore(session.subscribe, () => session.commentDraft(id));

  const patch = (change: Partial<CardDraft>) => setDraft((current) => current && { ...current, ...change });

  const titleField = useRef<TextFieldRef>(null);
  const title = useNativeState(base?.title ?? '');
  // Large text wraps the title (vertical axis), where Return arrives as "\n". The worklet turns it
  // into a space on the UI thread before it is drawn (`useReturnKey`); then editing ends. The
  // sheet stays open. A horizontal field never reports a newline (Return resigns it).
  const onTitleText = useReturnKey(title, 'space', (value, returned) => {
    if (!returned) return patch({ title: value });
    patch({ title: value.replace(/\n/g, ' ').trim() });
    void Promise.resolve().then(() => titleField.current?.blur()).catch(() => {});
  });

  const writes = base && draft ? cardWrites(base, draft) : [];
  const missing = !card || !draft || !base;

  function close() {
    closing.current = true;
    setClosed(true);
    setPresented(false);
  }

  function done() {
    if (closing.current || !base) return;
    for (const write of writes) {
      switch (write.kind) {
        case 'fields': session.updateCard(id, write.patch); break;
        case 'description':
          session.saveDescription(id, { original: base.description, markdown: write.markdown, plain: true });
          break;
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

  function remove(action: Removal) {
    if (!closing.current) removal.ask(id, action);
  }

  const column = draft && columns.find((c) => c.id === draft.columnId);

  return (
    <DetailsSheetFrame
      testIDPrefix="card"
      isPresented={presented}
      onCancel={close}
      onDone={done}
      onDismiss={onClose}
      dirty={!missing && writes.length > 0}
      doneDisabled={missing}
      tint={accent}
      footer={(
        <>
          {newLabel === undefined && !removal.asking ? alert : null}
          {removal.alert}
          <NewLabelSheet name={newLabel} session={session} alert={alert}
            onClose={() => setNewLabel(undefined)}
            onCreated={(labelId) => setDraft((current) => current && { ...current, labelIds: [...current.labelIds, labelId] })} />
        </>
      )}>
      {missing ? (
        <Section>
          <VStack alignment="leading" spacing={12} modifiers={[padding({ vertical: 8 })]}>
            {closed ? null : <Text>This card is no longer on the board.</Text>}
            {unsent ? (
              <VStack alignment="leading" spacing={6}>
                <Text>Unsent comment</Text>
                <Text modifiers={[textSelection(true)]}>{unsent}</Text>
                <Button label="Copy" testID="copy-unsent-comment" onPress={() => copyText(unsent)}
                  modifiers={[buttonStyle('borderless'), accessibilityLabel('Copy unsent comment')]} />
              </VStack>
            ) : null}
            <Button label="Close" testID="card-close" onPress={close}
              modifiers={[buttonStyle('borderless'), accessibilityLabel('Close')]} />
          </VStack>
        </Section>
      ) : (
        <>
          <Section>
            {/* On the first baseline, as a row: the circle's offset centres it on the title's first line. */}
            <HStack alignment="firstTextBaseline" spacing={10} modifiers={rowChrome(10)}>
              {hasDoneColumn(columns) ? null : (
                <CompletionCircle uid={`card-${id}`} testID="card-complete" title={draft.title}
                  completed={draft.done} color={accent} label={draft.done ? 'Mark as Not Done' : 'Mark as Done'}
                  onToggle={() => patch({ done: !draft.done })} />
              )}
              <TextField ref={titleField} axis={large ? 'vertical' : 'horizontal'} testID="card-title"
                placeholder="Title" text={title} onTextChange={onTitleText}
                modifiers={[
                  textFieldStyle('plain'), textInputAutocapitalization('never'), accessibilityLabel('Card title'),
                  ...(large ? [lineLimit()] : []),
                ]} />
            </HStack>
            <CardDescriptionField markdown={card.description} draft={draft.description}
              docKey={session.boardId + ':' + id}
              onChange={(description) => patch({ description })}
              // A kept draft's Resume/Discard is offered until the description is edited here (Resume
              // is such an edit); Done then saves the new text in its place.
              recovery={kept !== undefined && draft.description === base.description ? {
                markdown: kept, onDiscard: () => session.discardDescription(id),
              } : undefined} />
          </Section>
          <DueDatePicker value={cardDueToPicker(draft.due)} accent={accent}
            onChange={(due) => patch({ due: pickerToCardDue(due) })} />
          <CardLabels labels={labels} cards={columns.flatMap((c) => c.cards)} accent={accent}
            applied={draft.labelIds} recent={recentLabels}
            onChange={(labelIds) => patch({ labelIds })}
            onCreate={setNewLabel} />
          {comments ? (
            <Section>
              <Comments large={large} accent={accent} discussion={discussion} />
            </Section>
          ) : null}
          <Section>
            <PickerRow label="Column" value={column?.title ?? 'Choose'} icon="rectangle.stack" color={accent}
              testID="card-column">
              {columns.map((c) => (
                <Button key={c.id} testID={'card-column-' + c.id} label={c.title}
                  systemImage={c.id === column?.id ? 'checkmark' : undefined}
                  modifiers={[accessibilityLabel(c.title)]}
                  onPress={() => patch({ columnId: c.id })} />
              ))}
            </PickerRow>
            {archivable ? (
              <ActionRow label="Archive Card" spoken="Archive card" icon="archivebox" color="#FF9500" testID="archive-card"
                onPress={() => remove('Archive')} />
            ) : null}
            <ActionRow label="Delete Card" spoken="Delete card" icon="trash" color="#FF3B30" testID="delete-card"
              destructive onPress={() => remove('Delete')} />
          </Section>
        </>
      )}
    </DetailsSheetFrame>
  );
}
