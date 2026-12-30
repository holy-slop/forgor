import { Alert, Button, HStack, Image, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, fixedSize, font, foregroundStyle, frame, multilineTextAlignment } from '@expo/ui/swift-ui/modifiers';
import { Fragment, useSyncExternalStore } from 'react';
import { useDue } from '../deck/useDue';
import { indentTargets } from '../../model';
import type { DueCard } from '../../data/store/selectors';
import { HeldMark } from '../../ui/components/HeldMark';
import { NoticeAlert } from '../../ui/components/NoticeAlert';
import { EmptyState } from '../../ui/components/States';
import { formatDue } from '../../ui/dateFormat';
import { rowChrome, secondaryText, DEFAULT_LIST_COLOR } from '../../ui/theme';
import { useHeld } from '../conflicts/useHeldItems';
import type { AccountSource } from '../sources';
import { TaskRow } from '../tasks/TaskRow';
import { CompletionCircle } from '../tasks/TaskRowControls';
import { useSmartRows } from './useSmartRows';
import { sectionsFor } from './sections';
import { cardCaption, emptyResults, sectionHeading, subtreeMessage, type CardAction, type ResultsProps, type SearchResultsProps } from './smartProps';
import { useResultDeletion } from './useResultDeletion';

// Mount the alert outside the lazy List so a swipe far down the list can always present it.
export function useResultDelete(account: AccountSource) {
  const { remove, question, changed, dismissChanged } = useResultDeletion(account);
  const alert = changed ? (
    <NoticeAlert
      title="Deletion Cancelled"
      message="The reminder or its subtasks changed. Review the list before trying again."
      onDismiss={dismissChanged}
    />
  ) : question ? (
    <Alert
      title="Delete Reminder?"
      isPresented
      onIsPresentedChange={(shown) => {
        if (!shown) question.cancel();
      }}
    >
      <Alert.Trigger>
        <Text>{''}</Text>
      </Alert.Trigger>
      <Alert.Message>
        <Text>{subtreeMessage(question.count)}</Text>
      </Alert.Message>
      <Alert.Actions>
        <Button
          label="Cancel"
          role="cancel"
          testID="subtree-cancel"
          modifiers={[accessibilityLabel('Cancel')]}
          onPress={question.cancel}
        />
        <Button
          label="Delete"
          role="destructive"
          testID="subtree-confirm"
          modifiers={[accessibilityLabel('Delete reminder and subtasks')]}
          onPress={question.confirm}
        />
      </Alert.Actions>
    </Alert>
  ) : null;
  return { alert, remove };
}

function CardRow({ card, action, held }: { card: DueCard; action: CardAction; held: boolean }) {
  const overdue = useDue(card.due, !!card.done)?.overdue;
  const caption = cardCaption(card, formatDue(card.due));
  return (
    <HStack alignment="firstTextBaseline" spacing={12} modifiers={rowChrome(10)}>
      <CompletionCircle
        uid={'card-' + card.cardId}
        title={card.title}
        completed={false}
        color={DEFAULT_LIST_COLOR}
        onToggle={() => action(card, true)}
      />
      <Button
        testID={'due-card-' + card.cardId}
        modifiers={[buttonStyle('plain'), accessibilityLabel(card.title + ', ' + caption)]}
        onPress={() => action(card, false)}
      >
        <VStack alignment="leading" modifiers={[
          frame({ maxWidth: Infinity, alignment: 'leading' }), multilineTextAlignment('leading'),
          fixedSize({ horizontal: false, vertical: true }),
        ]}>
          <Text modifiers={[font({ textStyle: 'body' }), foregroundStyle('primary')]}>{card.title}</Text>
          {/* QA2 #9: the same secondary line as a reminder's due date (footnote, red when overdue). */}
          <HStack spacing={5}>
            <Image systemName="rectangle.stack" color={DEFAULT_LIST_COLOR} modifiers={[font({ textStyle: 'footnote' })]} />
            <Text modifiers={[font({ textStyle: 'footnote' }), overdue ? foregroundStyle('red') : secondaryText]}>
              {caption}
            </Text>
          </HStack>
        </VStack>
      </Button>
      {held ? <HeldMark kind="card" id={card.cardId} /> : null}
    </HStack>
  );
}

export function SearchResults({ remove, query, services, details }: SearchResultsProps) {
  const { account } = services;
  const tasks = useSyncExternalStore(account.subscribe, account.tasks);
  const results = useSmartRows(account, sectionsFor('search:' + query, { tasks, dueItems: [] }, new Date(), true));
  const notice = account.lists().map((l) => account.listSource(l.id)).find((c) => c.getSnapshot().notice);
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
      <Results
        remove={remove}
        results={results}
        services={services}
        details={details}
        search
      />
    </>
  );
}

export function Results({ remove, results, services, details, card, add, search, inline, more }: ResultsProps) {
  const { account } = services;
  const { groups, rows } = results;
  const held = useHeld();
  const listInfo = (listId: string) => account.lists().find((l) => l.id === listId);
  const targets = new Map([...rows].map(([listId, list]) => [listId, indentTargets(list)]));
  return (
    <>
      {!more && !groups.some((group) => group.items.length > 0) ? (
        <EmptyState {...emptyResults(search)} />
      ) : null}
      {groups.map((group, index) => {
        const list = group.listId ? listInfo(group.listId) : undefined;
        const { title, color, plus } = sectionHeading(group, list, !!add);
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
              {add && plus ? (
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
                return card ? (
                  <CardRow key={item.key} card={item.card} action={card} held={held.card(item.card.boardId, item.card.cardId)} />
                ) : null;
              const props = results.props(item, group);
              if (!props) return null;
              const {
                listId,
                task: { uid },
              } = item;
              const edit = inline && !props.actions.readOnly;
              const info = async () => {
                if ((await results.finish()) && account.task(listId, uid)) details({ listId, uid });
              };
              return (
                <TaskRow
                  key={item.key}
                  {...props}
                  actions={{ ...props.actions, remove: (id: string) => remove(listId, id) }}
                  titleAction={{
                    label: (edit ? 'Edit ' : 'Open ') + (item.task.title || 'reminder'),
                    onPress: edit ? () => props.actions.startEditing(uid) : info,
                  }}
                  listName={listInfo(listId)?.name}
                  canIndent={item.hasChildren !== undefined && !!targets.get(listId)?.has(uid)}
                  onInfo={info}
                  held={held.task(listId, uid)}
                />
              );
            })}
          </Fragment>
        );
      })}
      {more}
    </>
  );
}
