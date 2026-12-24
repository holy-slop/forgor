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

import { cardDraftOf, cardWrites, type CardDraft, type DeckBoardController, type DeckLabel } from '../../data/deck';
import type { LocalMeta } from '../../data/local';
import { Badge } from '../../ui/components/Badge';
import { DetailsSheetFrame } from '../../ui/details/DetailsSheetFrame';
import { PickerRow } from '../../ui/details/PickerRow';
import { useReturnKey } from '../../ui/returnKey';
import { rowChrome, rowHitShape } from '../../ui/theme';
import { DueDatePicker } from '../tasks/details/DueDatePicker';
import { CompletionCircle } from '../tasks/TaskRowControls';
import { displayColor, hasDoneColumn } from './board';
import { Comments, useDiscussion } from './CardComments';
import { CardDescriptionField } from './CardDescriptionField';
import { CardLabels, NewLabelSheet } from './CardLabels';
import { cardDueToPicker, labelTitles, pickerToCardDue } from './details';
import { type Removal, useCardRemoval } from './useCardRemoval';
import { useDeckNotices } from './useDeckNotices';

interface SheetProps {
  controller: DeckBoardController;
  cardId: number | null;
  /** The sheet has gone (after Done, Cancel, Archive or Delete). */
  onClose(): void;
  /** Where recently used labels are kept (spec 18); without it the options rank by use only. */
  meta?: LocalMeta;
}

/**
 * A Deck card's details, in the same sheet as a task's (spec 14-16, 19-21). Edits to the title,
 * description, due date, labels, done state and column are a draft until Done, which writes only
 * what changed (`cardWrites`), fields first and the move last. Cancel discards the draft (asking
 * first when there are changes). Comments are not part of the draft: Send queues them at once
 * (shown "Waiting to send" until they are posted, also offline). Archive and Delete (with the Column row,
 * as the Columns view's rows have no commands) act after their alert (`useCardRemoval`) and close
 * the sheet without applying the draft.
 */
export function CardDetailsSheet({ controller, cardId, onClose, meta }: SheetProps) {
  return cardId === null ? null : (
    <Presentation key={controller.boardId + ':' + cardId} controller={controller} id={cardId} onClose={onClose}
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

function Presentation({ controller, id, onClose, meta }: {
  controller: DeckBoardController; id: number; onClose(): void; meta?: LocalMeta;
}) {
  const { board, stacks } = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const card = controller.card(id);
  const accent = displayColor(board.color);
  const large = useWindowDimensions().fontScale >= 1.35;
  const [presented, setPresented] = useState(true);
  // What the sheet opened with: the dirty baseline, and the server text the description's
  // conflict check compares against (`original`).
  const [base, setBase] = useState<CardDraft | undefined>(() => card && cardDraftOf(card));
  const [draft, setDraft] = useState<CardDraft | undefined>(base);
  const [newLabel, setNewLabel] = useState<string>();
  // The ref guards repeated presses; the state is for rendering.
  const closing = useRef(false);
  const [closed, setClosed] = useState(false);
  const { alert, notify } = useDeckNotices(controller);
  // Archive and Delete close the sheet without applying the draft: the card is gone (or archived),
  // so nothing may be written to it afterwards.
  const removal = useCardRemoval(controller, () => close());
  const discussion = useDiscussion(controller, id, notify);
  const recentLabels = useRecentLabels(meta);
  const failed = controller.descriptionDraft(id);
  const pending = !!failed?.pending;

  // A save that was running when the sheet opened showed its own text, and the field could not be
  // edited meanwhile. When it ends (saved, or rolled back after a failure), start over from the
  // card's text, so a rejected text is not shown as if it were saved.
  const [wasPending, setWasPending] = useState(pending);
  if (wasPending !== pending) {
    setWasPending(pending);
    if (!pending && card && base && draft && draft.description === base.description) {
      setBase({ ...base, description: card.description });
      setDraft({ ...draft, description: card.description });
    }
  }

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

  const resolved = (d: CardDraft): CardDraft => ({
    ...d, labelIds: [...new Set(d.labelIds.map((labelId) => controller.resolveId(labelId)))],
  });
  const writes = base && draft ? cardWrites(resolved(base), resolved(draft)) : [];
  const missing = !card || !draft || !base;
  // Labels the draft may name: the board's, and any the card still shows.
  const labels: DeckLabel[] = [...board.labels, ...(card?.labels ?? []).filter((l) => !board.labels.some((b) => b.id === l.id))];

  function close() {
    closing.current = true;
    setClosed(true);
    setPresented(false);
  }

  function done() {
    if (closing.current || !base) return;
    for (const write of writes) {
      switch (write.kind) {
        case 'fields': controller.updateCard(id, write.patch); break;
        case 'description':
          controller.saveDescription(id, { original: base.description, markdown: write.markdown, plain: true });
          break;
        case 'label':
          if (write.on) controller.assignLabel(id, write.labelId);
          else controller.unassignLabel(id, write.labelId);
          break;
        case 'done': controller.setDone(id, write.done); break;
        case 'move': controller.moveCardToStackEnd(id, write.stackId); break;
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

  const column = draft && stacks.find((s) => s.id === controller.resolveId(draft.stackId));
  const unsent = controller.commentDraft(id);
  // Comments queued for a card that is gone (new ones and edits): their texts stay at hand (Copy) until they are dealt with.
  const queuedTexts = missing
    ? controller.commentView(id).rows.filter((row) => row.queued && row.message !== row.comment?.message) : [];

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
          <NewLabelSheet name={newLabel} controller={controller} alert={alert}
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
            {queuedTexts.map((row) => (
              <VStack key={row.key} alignment="leading" spacing={6}>
                <Text>Comment waiting to send</Text>
                <Text modifiers={[textSelection(true)]}>{row.message}</Text>
                <Button label="Copy" testID={'copy-queued-comment-' + row.key} onPress={() => copyText(row.message)}
                  modifiers={[buttonStyle('borderless'), accessibilityLabel('Copy comment waiting to send')]} />
              </VStack>
            ))}
            <Button label="Close" testID="card-close" onPress={close}
              modifiers={[buttonStyle('borderless'), accessibilityLabel('Close')]} />
          </VStack>
        </Section>
      ) : (
        <>
          <Section>
            {/* On the first baseline, as a row: the circle's offset centres it on the title's first line. */}
            <HStack alignment="firstTextBaseline" spacing={10} modifiers={rowChrome(10)}>
              {hasDoneColumn(stacks) ? null : (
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
              docKey={controller.boardId + ':' + id}
              onChange={(description) => patch({ description })}
              // A failed save's Resume/Discard is offered until the description is edited here (Resume
              // is such an edit); Done then saves the new text in its place.
              recovery={failed && (failed.pending || draft.description === base.description) ? {
                pending: failed.pending, markdown: failed.markdown, onDiscard: () => controller.discardDescription(id),
              } : undefined} />
          </Section>
          <DueDatePicker value={cardDueToPicker(draft.duedate)} accent={accent}
            onChange={(due) => patch({ duedate: pickerToCardDue(due) })} />
          <CardLabels labels={labels} cards={stacks.flatMap((s) => s.cards)} accent={accent}
            applied={draft.labelIds.map((labelId) => controller.resolveId(labelId))} recent={recentLabels}
            onChange={(labelIds) => patch({ labelIds })}
            onCreate={setNewLabel} />
          <Section>
            <Comments large={large} accent={accent} discussion={discussion} />
          </Section>
          <Section>
            <PickerRow label="Column" value={column?.title ?? 'Choose'} icon="rectangle.stack" color={accent}
              testID="card-column">
              {stacks.map((stack) => (
                <Button key={stack.id} testID={'card-column-' + stack.id} label={stack.title}
                  systemImage={stack.id === column?.id ? 'checkmark' : undefined}
                  modifiers={[accessibilityLabel(stack.title)]}
                  onPress={() => patch({ stackId: stack.id })} />
              ))}
            </PickerRow>
            <ActionRow label="Archive Card" spoken="Archive card" icon="archivebox" color="#FF9500" testID="archive-card"
              onPress={() => remove('Archive')} />
            <ActionRow label="Delete Card" spoken="Delete card" icon="trash" color="#FF3B30" testID="delete-card"
              destructive onPress={() => remove('Delete')} />
          </Section>
        </>
      )}
    </DetailsSheetFrame>
  );
}
