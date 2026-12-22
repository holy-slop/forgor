import { Button, HStack, Image, List, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, frame, padding, tint } from '@expo/ui/swift-ui/modifiers';
import { type ReactElement, useCallback, useEffect, useRef, useState } from 'react';

import type { DeckBoardController, DeckCard, DeckStack } from '../../data/deck';
import { rowChrome } from '../../ui/theme';
import { EditableTitle } from '../tasks/EditableTitle';
import { CompletionCircle, InfoButton } from '../tasks/TaskRowControls';
import { entryRows, entryStillVisible, hasDoneColumn, insertCard, type Field } from './board';
import { CardLines } from './CardLines';

/** Saves a field's text; an unchanged title (ignoring outer spaces) is never written. */
function save(controller: DeckBoardController, stack: number, field: Field, text: string) {
  if (field.card === undefined) return insertCard(controller, stack, field.index, text);
  if (text !== field.initial.trim()) {
    const card = controller.card(field.card);
    if (!card) controller.recoverTitle(text);
    else if (card.title.trim() !== text) controller.updateCard(field.card, { title: text });
  }
  return field.card;
}

/** New-card rows among the shown editors (an existing card's editor replaces its row). */
const drafted = (...fields: (Field | undefined)[]) => fields.filter(f => f && f.card === undefined).length;

/**
 * Keyboard entry in one column: a new card at the end (the + bubble), or the title of `card`
 * edited in place (a tap on it), then Reminders' flow from row to row. Every editor is an
 * `EditableTitle`; on Return, Backspace or a tap on another title the old one stays mounted
 * ("retiring") until the new one reports focus, so the keyboard never dips. Keep the old row keyed
 * by field UID through focus transfer, even as its server ID arrives.
 */
export function CardEntry({ controller, stackId, card, stack, accent, close, onInfo, onRows, renderCard }: {
  controller: DeckBoardController;
  stackId: number;
  /** Start by editing this card's title instead of a new card at the end. */
  card?: number;
  stack: DeckStack;
  accent: string;
  close: () => void;
  /** The (i) of an edited card: open its details (after saving the typed title). */
  onInfo?: (card: number) => void;
  /** The number of new-card rows changed by `delta` (for the List's row-count animation). */
  onRows?: (delta: number) => void;
  /** A card row; `edit` hands the keyboard to its title. */
  renderCard: (card: DeckCard, edit: () => void) => ReactElement;
}) {
  const [drafts] = useState(() => new Map<string, string>());
  const [field, setField] = useState<Field>(() => {
    const index = card === undefined ? -1 : stack.cards.findIndex(c => c.id === card);
    if (card !== undefined) return { uid: 'deck-0', index, card, initial: stack.cards[index]?.title ?? '' };
    return { uid: 'deck-0', index: stack.cards.length, initial: controller.getSnapshot().recoveredTitle ?? '' };
  });
  const active = useRef(field);
  const [retiring, setRetiring] = useState<Field>();
  const finished = useRef(false);
  const displaced = useRef<string | null>(null);
  const sequence = useRef(0);
  const shownDrafts = useRef(drafted(field));

  // Batched with the state change that adds or removes the row, so the List animates that change.
  const report = useCallback((count: number) => {
    const delta = count - shownDrafts.current;
    shownDrafts.current = count;
    if (delta) onRows?.(delta);
  }, [onRows]);

  useEffect(() => {
    if (!retiring) return;
    const timeout = setTimeout(() => {
      setRetiring(undefined);
      report(drafted(active.current));
    }, 800);
    return () => clearTimeout(timeout);
  }, [retiring, report]);

  const saveOnDismiss = useCallback(() => {
    if (finished.current) return;
    const current = active.current;
    const text = drafts.get(current.uid)?.trim() ?? '';
    const missing = !entryStillVisible(controller, stackId, current);
    if (!missing && !text) return;
    if (missing) displaced.current = text;
    finished.current = true;
    if (current.card === undefined && current.initial) controller.clearRecoveredTitle();
    if (text) save(controller, stackId, current, text);
  }, [controller, drafts, stackId]);

  useEffect(() => saveOnDismiss, [saveOnDismiss]);

  function handoff(previous: Field, index: number, card?: DeckCard) {
    const next = { uid: 'deck-' + ++sequence.current, index, card: card?.id, initial: card?.title ?? '' };
    setRetiring(previous);
    active.current = next;
    setField(next);
    report(drafted(next, previous));
  }

  /** A tap on another card's title: save this field, then hand the keyboard over (like Return). */
  function edit(card: DeckCard) {
    const current = active.current;
    if (finished.current || !entryStillVisible(controller, stackId, current)) return;
    const text = (drafts.get(current.uid) ?? current.initial).trim();
    drafts.delete(current.uid);
    if (current.card === undefined && current.initial) controller.clearRecoveredTitle();
    const saved = text ? save(controller, stackId, current, text) : current.card;
    const index = controller.cardsOf(stackId).findIndex(c => c.id === card.id);
    handoff({ ...current, card: saved }, index, card);
  }

  /** The (i): keep what was typed, end the entry and open the card's details. */
  function info(card: number) {
    saveOnDismiss();
    finished.current = true;
    onInfo?.(card);
  }

  function finish(uid: string, value: string, again: boolean) {
    const current = active.current;
    if (uid !== current.uid) return;
    const text = value.trim();
    // Native blur can deliver a newer value even after refresh unmounted the field.
    if (displaced.current !== null) {
      if (text && text !== displaced.current) save(controller, stackId, current, text);
      displaced.current = text;
      return;
    }
    if (finished.current) return;
    if (!entryStillVisible(controller, stackId, current)) {
      // Blur can also race ahead of the effect with an empty or reset native field.
      if (text && text !== current.initial) drafts.set(uid, text);
      saveOnDismiss();
      close();
      return;
    }
    drafts.delete(uid);
    if (current.card === undefined && current.initial) controller.clearRecoveredTitle();
    if (text) {
      const card = save(controller, stackId, current, text);
      if (again) {
        const index = controller.cardsOf(stackId).findIndex(c => c.id === controller.resolveId(card));
        return handoff({ ...current, card }, index + 1);
      }
    }
    finished.current = true;
    close();
  }

  function backspace(uid: string) {
    const current = active.current;
    if (finished.current || current.uid !== uid) return;
    drafts.delete(uid);
    const cards = controller.cardsOf(stackId);
    const index = current.card === undefined ? Math.min(current.index, cards.length)
      : cards.findIndex(c => c.id === controller.resolveId(current.card!));
    if (index > 0) {
      if (current.card === undefined && current.initial) controller.clearRecoveredTitle();
      handoff(current, index - 1, cards[index - 1]);
    } else finish(uid, '', false);
  }

  const visible = entryStillVisible(controller, stackId, field);
  useEffect(() => {
    if (visible || finished.current || active.current !== field) return;
    saveOnDismiss();
    close();
  }, [visible, close, field, saveOnDismiss]);

  const rows = entryRows(controller, stack.cards, retiring, field);
  // Saved rows on a board with a done column have no completion circle (spec 21).
  const doneColumn = hasDoneColumn(controller.getSnapshot().stacks);

  return (
    <List.ForEach data={rows} recycling={false} keyExtractor={row => 'uid' in row ? row.uid : String(row.id)}>
      {({ item }) => {
        if ('id' in item) return renderCard(item, () => edit(item));
        const saved = item.card === undefined ? undefined : controller.card(item.card);
        // CardRow's metrics, so the title stays put when the draft becomes a card. The same element
        // tree for a new and a saved card: a retiring draft that gets its card keeps its field.
        return (
          <HStack alignment="firstTextBaseline" spacing={12} modifiers={[...rowChrome(10), padding({ vertical: 2 }), tint(accent)]}>
            {doneColumn ? null : saved ? (
              <CompletionCircle uid={`card-${saved.id}`} title={saved.title} completed={!!saved.done} color={accent}
                onToggle={() => controller.setDone(saved.id, !saved.done)} />
            ) : <Image systemName="circle" size={22} color="#C7C7CC" />}
            <VStack alignment="leading" spacing={2} modifiers={[frame({ maxWidth: Infinity, alignment: 'leading' })]}>
              <EditableTitle key={item.uid} uid={item.uid} initialTitle={item.initial} drafts={drafts}
                label={item.card === undefined ? 'New card title in ' + stack.title : 'Edit card title in ' + stack.title}
                onSubmitTitle={(uid, value) => finish(uid, value, true)}
                onBlurTitle={(uid, value) => finish(uid, value, false)}
                onFocusTitle={uid => {
                  if (uid !== active.current.uid) return;
                  setRetiring(undefined);
                  report(drafted(active.current));
                }}
                onBackspaceEmpty={backspace} />
              {saved ? <CardLines card={saved} /> : null}
            </VStack>
            {/* Like a task row being edited: its (i) opens the details. */}
            {saved && onInfo ? (
              <InfoButton uid={`card-${saved.id}`} testID={`card-info-${saved.id}`} title={saved.title} color={accent}
                onPress={() => info(saved.id)} />
            ) : null}
            {item === field ? (
              <Button label="Done" testID="finish-card" modifiers={[buttonStyle('borderless'), accessibilityLabel('Finish editing card')]}
                onPress={() => finish(field.uid, drafts.get(field.uid) ?? field.initial, false)} />
            ) : null}
          </HStack>
        );
      }}
    </List.ForEach>
  );
}
