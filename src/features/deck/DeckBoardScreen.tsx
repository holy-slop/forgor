import { HStack, Image, List, ProgressView, Section, Text, Toolbar, VStack } from '@expo/ui/swift-ui';
import {
  font,
  foregroundStyle,
  lineLimit,
  listRowSeparator,
  navigationTitle,
  refreshable,
} from '@expo/ui/swift-ui/modifiers';
import { useCallback, useEffect, useState } from 'react';

import type { NextcloudAccount } from '../../data/account';
import { fetchStacks, type DeckBoard, type DeckStack } from '../../data/deck';
import { dueDate } from '../../model';
import { secondaryText as secondary } from '../../ui/theme';

/** Deck dues are "YYYY-MM-DD" (no time) or a UTC instant, like task dues. */
function formatDue(due: string): string {
  return dueDate(due).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** A Deck board as a plain list: one section per stack, one row per card. Read-only. */
export function DeckBoardScreen({ account, board }: { account: NextcloudAccount; board: DeckBoard }) {
  const [stacks, setStacks] = useState<DeckStack[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    () =>
      fetchStacks(account, board.id).then(
        (s) => {
          setStacks(s);
          setError(null);
        },
        (err: unknown) => setError(err instanceof Error ? err.message : String(err))
      ),
    [account, board.id]
  );

  useEffect(() => {
    load();
  }, [load]);

  return (
    <Toolbar modifiers={[navigationTitle(board.title)]}>
      <List modifiers={[refreshable(load)]}>
        {stacks === null && !error ? <ProgressView /> : null}
        {error ? <Text modifiers={[foregroundStyle('red')]}>{error}</Text> : null}
        {(stacks ?? []).map((stack) => (
          <Section key={stack.id} title={`${stack.title} (${stack.cards.length})`}>
            {stack.cards.length === 0 ? <Text modifiers={[secondary]}>No cards</Text> : null}
            {stack.cards.map((card) => (
              <HStack
                key={card.id}
                spacing={12}
                alignment="firstTextBaseline"
                modifiers={[listRowSeparator('hidden')]}>
                <Image
                  systemName={card.done ? 'checkmark.circle.fill' : 'circle'}
                  size={20}
                  color={card.done ? '#34C759' : '#C7C7CC'}
                />
                <VStack alignment="leading" spacing={2}>
                  <Text>{card.title}</Text>
                  {card.description ? (
                    // Deck descriptions are often several lines (Markdown); cut off only long ones.
                    <Text modifiers={[font({ size: 15 }), secondary, lineLimit(12)]}>{card.description}</Text>
                  ) : null}
                  {card.duedate || card.labels.length > 0 ? (
                    <Text modifiers={[font({ size: 15 }), secondary]}>
                      {[card.duedate ? formatDue(card.duedate) : '', ...card.labels.map((l) => `#${l.title}`)]
                        .filter(Boolean)
                        .join('  ')}
                    </Text>
                  ) : null}
                </VStack>
              </HStack>
            ))}
          </Section>
        ))}
      </List>
    </Toolbar>
  );
}
