import { Button, HStack, Image, List } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, padding, tint } from '@expo/ui/swift-ui/modifiers';
import { type ReactElement, useCallback, useEffect, useRef, useState } from 'react';

import type { DeckBoardController, DeckCard, DeckStack } from '../../data/deck';
import { rowChrome } from '../../ui/theme';
import { EditableTitle } from '../tasks/EditableTitle';
import { entryRows, entryStillVisible, hasDoneColumn, insertCard, type Field } from './board';

function save(controller: DeckBoardController, stack: number, field: Field, text: string) {
  if (field.card === undefined) return insertCard(controller, stack, field.index, text);
  if (text !== field.initial) {
    const card = controller.card(field.card);
    if (!card) controller.recoverTitle(text);
    else if (card.title !== text) controller.updateCard(field.card, { title: text });
  }
  return field.card;
}

/** Keep the old row keyed by field UID through focus transfer, even as its server ID arrives. */
export function CardEntry({ controller, stackId, stack, accent, close, renderCard }: {
  controller: DeckBoardController;
  stackId: number;
  stack: DeckStack;
  accent: string;
  close: () => void;
  renderCard: (card: DeckCard) => ReactElement;
}) {
  const [drafts] = useState(() => new Map<string, string>());
  const [field, setField] = useState<Field>(() => ({
    uid: 'deck-0', index: stack.cards.length, initial: controller.getSnapshot().recoveredTitle ?? '',
  }));
  const active = useRef(field);
  const [retiring, setRetiring] = useState<Field>();
  const finished = useRef(false);
  const displaced = useRef<string | null>(null);
  const sequence = useRef(0);

  useEffect(() => {
    if (!retiring) return;
    const timeout = setTimeout(() => setRetiring(undefined), 800);
    return () => clearTimeout(timeout);
  }, [retiring]);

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
      {({ item }) => 'id' in item ? renderCard(item) : (
        // CardRow's metrics, so the title stays put when the draft becomes a card.
        <HStack alignment="firstTextBaseline" spacing={12} modifiers={[...rowChrome(10), padding({ vertical: 2 }), tint(accent)]}>
          {doneColumn ? null : <Image systemName="circle" size={22} color="#C7C7CC" />}
          <EditableTitle key={item.uid} uid={item.uid} initialTitle={item.initial} drafts={drafts}
            label={item.card === undefined ? 'New card title in ' + stack.title : 'Edit card title in ' + stack.title}
            onSubmitTitle={(uid, value) => finish(uid, value, true)}
            onBlurTitle={(uid, value) => finish(uid, value, false)}
            onFocusTitle={uid => { if (uid === active.current.uid) setRetiring(undefined); }}
            onBackspaceEmpty={backspace} />
          {item === field ? (
            <Button label="Done" testID="finish-card" modifiers={[buttonStyle('borderless'), accessibilityLabel('Finish editing card')]}
              onPress={() => finish(field.uid, drafts.get(field.uid) ?? field.initial, false)} />
          ) : null}
        </HStack>
      )}
    </List.ForEach>
  );
}
