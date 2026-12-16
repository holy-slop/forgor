import { Button, HStack, Image, Text, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, font, frame, padding, tint } from '@expo/ui/swift-ui/modifiers';
import { useEffect, useRef, useState } from 'react';

import type { DeckBoardController } from '../../data/deck';
import { secondaryText } from '../../ui/theme';
import { EditableTitle } from '../tasks/EditableTitle';

interface Field { uid: string; card?: number; initial: string }

/** Pin the inline row above the keyboard even when the target list is scrolled offscreen. */
export function CardEntry({ controller, stackId, title, accent, close }: {
  controller: DeckBoardController;
  stackId: number;
  title: string;
  accent: string;
  close: () => void;
}) {
  const [drafts] = useState(() => new Map<string, string>());
  const [field, setField] = useState<Field>({ uid: 'deck-0', initial: '' });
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
    const { uid, card } = active.current;
    const text = drafts.get(uid)?.trim();
    if (!text || finished.current) return;
    finished.current = true;
    if (card === undefined) controller.createCard(stackId, text);
    else controller.updateCard(card, { title: text });
    drafts.delete(uid);
  }, [controller, drafts, stackId]);

  function handoff(card?: number) {
    const next = { uid: 'deck-' + ++sequence.current, card, initial: card ? controller.card(card)?.title ?? '' : '' };
    setRetiring(active.current);
    active.current = next;
    setField(next);
  }

  function finish(uid: string, value: string, again: boolean) {
    drafts.delete(uid);
    if (finished.current || uid !== active.current.uid) return;
    const text = value.trim();
    if (text) {
      const { card } = active.current;
      if (card === undefined) controller.createCard(stackId, text);
      else controller.updateCard(card, { title: text });
      if (again) return handoff();
    }
    finished.current = true;
    close();
  }

  return (
    <VStack alignment="leading" spacing={4} modifiers={[padding({ horizontal: 16, vertical: 8 }), tint(accent)]}>
      <Text modifiers={[font({ textStyle: 'caption' }), secondaryText]}>{title}</Text>
      <HStack>
        <Image systemName="circle" size={22} color="#C7C7CC" />
        {[retiring, field].map(item => item ? (
          <VStack key={item.uid} modifiers={item === retiring ? [frame({ width: 0, height: 0 })] : []}>
            <EditableTitle uid={item.uid} initialTitle={item.initial} drafts={drafts}
              onSubmitTitle={(uid, value) => finish(uid, value, true)}
              onBlurTitle={(uid, value) => finish(uid, value, false)}
              onFocusTitle={uid => { if (uid === active.current.uid) setRetiring(undefined); }}
              onBackspaceEmpty={uid => {
                if (active.current.uid !== uid) return;
                drafts.delete(uid);
                const cards = controller.cardsOf(stackId);
                const card = active.current.card;
                const index = card === undefined ? cards.length : cards.findIndex(c => c.id === controller.resolveId(card));
                if (index > 0) handoff(cards[index - 1].id);
                else close();
              }} />
          </VStack>
        ) : null)}
        <Button label="Done" testID="finish-card" modifiers={[accessibilityLabel('Finish editing card')]}
          onPress={() => finish(field.uid, drafts.get(field.uid) ?? field.initial, false)} />
      </HStack>
    </VStack>
  );
}
