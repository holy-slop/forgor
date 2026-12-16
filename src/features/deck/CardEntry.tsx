import { Button, HStack, Image, List } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, tint } from '@expo/ui/swift-ui/modifiers';
import { type ReactElement, useEffect, useRef, useState } from 'react';

import type { DeckBoardController, DeckCard, DeckStack } from '../../data/deck';
import { rowChrome } from '../../ui/theme';
import { EditableTitle } from '../tasks/EditableTitle';
import { entryRows, entryStillVisible, insertCard, type Field } from './board';

function save(controller: DeckBoardController, stack: number, field: Field, text: string) {
  if (field.card === undefined) return insertCard(controller, stack, field.index, text);
  if (text !== field.initial && entryStillVisible(controller, stack, field)) controller.updateCard(field.card, { title: text });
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
  const [field, setField] = useState<Field>({ uid: 'deck-0', index: stack.cards.length, initial: '' });
  const active = useRef(field);
  const [retiring, setRetiring] = useState<Field>();
  const finished = useRef(false);
  const sequence = useRef(0);

  useEffect(() => {
    if (!retiring) return;
    const timeout = setTimeout(() => setRetiring(undefined), 800);
    return () => clearTimeout(timeout);
  }, [retiring]);

  useEffect(() => () => {
    const current = active.current;
    const text = drafts.get(current.uid)?.trim();
    if (!text || finished.current) return;
    finished.current = true;
    save(controller, stackId, current, text);
    drafts.delete(current.uid);
  }, [controller, drafts, stackId]);

  function handoff(previous: Field, index: number, card?: DeckCard) {
    const next = { uid: 'deck-' + ++sequence.current, index, card: card?.id, initial: card?.title ?? '' };
    setRetiring(previous);
    active.current = next;
    setField(next);
  }

  function finish(uid: string, value: string, again: boolean) {
    drafts.delete(uid);
    const current = active.current;
    if (finished.current || uid !== current.uid) return;
    const text = value.trim();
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
    if (index > 0) handoff(current, index - 1, cards[index - 1]);
    else finish(uid, '', false);
  }

  const visible = entryStillVisible(controller, stackId, field);
  useEffect(() => {
    if (visible) return;
    finished.current = true;
    close();
  }, [visible, close]);

  const rows = entryRows(controller, stack.cards, retiring, field);

  return (
    <List.ForEach data={rows} recycling={false} keyExtractor={row => 'uid' in row ? row.uid : String(row.id)}>
      {({ item }) => 'id' in item ? renderCard(item) : (
        <HStack spacing={10} modifiers={[...rowChrome(10), tint(accent)]}>
          <Image systemName="circle" size={22} color="#C7C7CC" />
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
