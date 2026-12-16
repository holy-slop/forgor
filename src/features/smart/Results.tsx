import { Button, HStack, Image, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, font, foregroundStyle } from '@expo/ui/swift-ui/modifiers';
import { Fragment, useState } from 'react';
import { indentTargets } from '../../model';
import type { DueItem } from '../../data/dueItems';
import { EmptyState } from '../../ui/components/States';
import { rowChrome, secondaryText, DEFAULT_LIST_COLOR } from '../../ui/theme';
import type { HomeServices } from '../home/useHome';
import { TaskRow } from '../tasks/TaskRow';
import { CompletionCircle } from '../tasks/TaskRowControls';
import { formatDue } from '../tasks/TaskRowDetails';
import type { DetailsTarget } from '../tasks/details/TaskDetailsSheet';
import { useSmartRows } from './useSmartRows';
import { sectionsFor, type Section } from './sections';

export type CardAction = (card: DueItem, done: boolean) => void;

function CardRow({ card, action }: { card: DueItem; action: CardAction }) {
  const caption = 'Deck · ' + card.boardTitle + ' · ' + formatDue(card.due);
  return (
    <HStack spacing={12} modifiers={rowChrome(10)}>
      <CompletionCircle
        uid={'card-' + card.cardId}
        title={card.title}
        completed={false}
        color={DEFAULT_LIST_COLOR}
        onToggle={() => action(card, true)}
      />
      <Button
        testID={'due-card-' + card.cardId}
        modifiers={[buttonStyle('borderless'), accessibilityLabel(card.title + ', ' + caption)]}
        onPress={() => action(card, false)}
      >
        <VStack alignment="leading">
          <Text modifiers={[foregroundStyle('primary')]}>{card.title}</Text>
          <HStack>
            <Image systemName="rectangle.stack" />
            <Text modifiers={[secondaryText]}>{caption}</Text>
          </HStack>
        </VStack>
      </Button>
    </HStack>
  );
}

export function SearchResults({
  query,
  services,
  details,
}: {
  query: string;
  services: HomeServices;
  details: (target: DetailsTarget) => void;
}) {
  const { store } = services;
  const [inline, setInline] = useState(false);
  const label = inline ? 'Done' : 'Edit Titles';
  const notice = store
    .getSnapshot()
    .lists.map((l) => store.controllerFor(l.url))
    .find((c) => c.getSnapshot().notice);
  const results = useSmartRows(store, sectionsFor('search:' + query, store.getSnapshot(), new Date(), true));
  return (
    <>
      {results.bindings}
      {notice ? (
        <Button
          label={notice.getSnapshot().notice}
          testID="search-notice"
          modifiers={[...rowChrome(10), accessibilityLabel(notice.getSnapshot().notice + ' · Dismiss')]}
          onPress={() => notice.clearNotice()}
        />
      ) : null}
      {inline || results.groups.length ? (
        <Button
          label={label}
          testID="search-edit"
          modifiers={[...rowChrome(10), accessibilityLabel(label)]}
          onPress={async () => {
            if (await results.finish()) setInline(!inline);
          }}
        />
      ) : null}
      <Results results={results} services={services} details={details} search inline={inline} />
    </>
  );
}

export function Results({
  results,
  services,
  details,
  card,
  add,
  search,
  inline,
}: {
  results: ReturnType<typeof useSmartRows>;
  services: HomeServices;
  details: (target: DetailsTarget) => void;
  card?: CardAction;
  add?: (s: Section) => void;
  search?: boolean;
  inline?: boolean;
}) {
  const { store } = services;
  const { groups, rows } = results;
  const targets = new Map([...rows].map(([url, list]) => [url, indentTargets(list)]));
  if (!groups.length)
    return (
      <EmptyState
        symbol={search ? 'magnifyingglass' : 'checklist'}
        title={search ? 'No Results' : 'No Reminders'}
        message={search ? 'Try another title, note or tag.' : 'There are no reminders here.'}
      />
    );
  return (
    <>
      {groups.map((group, index) => {
        const list = group.listUrl ? store.listInfo(group.listUrl) : undefined;
        const title = group.title ?? list?.displayName ?? 'Reminders';
        const color = list?.color || DEFAULT_LIST_COLOR;
        const plus = add && !list?.readOnly && (list || group.day);
        return (
          <Fragment key={group.id}>
            <HStack modifiers={rowChrome(10)}>
              <Text
                modifiers={[
                  font({ textStyle: 'title3', weight: 'bold' }),
                  foregroundStyle(list ? color : group.id === 'overdue' ? 'red' : 'primary'),
                ]}
              >
                {title}
              </Text>
              <Spacer />
              {plus ? (
                <Button
                  testID={'section-add-' + index}
                  modifiers={[buttonStyle('borderless'), accessibilityLabel('Add reminder to ' + title)]}
                  onPress={() => add(group)}
                >
                  <Image systemName="plus" color={color} />
                </Button>
              ) : null}
            </HStack>
            {group.items.map((item) => {
              if (item.kind === 'deck')
                return card ? <CardRow key={item.key} card={item.card} action={card} /> : null;
              const props = results.props(item, group);
              if (!props) return null;
              const {
                listUrl,
                task: { uid },
              } = item;
              const info = async () => {
                if ((await results.finish()) && store.task(listUrl, uid)) details({ listUrl, uid });
              };
              return (
                <TaskRow
                  key={item.key}
                  {...props}
                  actions={search && !inline ? { ...props.actions, startEditing: info } : props.actions}
                  listName={store.listInfo(listUrl)?.displayName}
                  canIndent={item.hasChildren !== undefined && !!targets.get(listUrl)?.has(uid)}
                  onInfo={info}
                />
              );
            })}
          </Fragment>
        );
      })}
    </>
  );
}
