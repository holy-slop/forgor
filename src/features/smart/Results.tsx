import { Alert, Button, HStack, Image, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, fixedSize, font, foregroundStyle, frame, multilineTextAlignment } from '@expo/ui/swift-ui/modifiers';
import { Fragment, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useDue } from '../deck/useDue';
import { descendantsOf, indentTargets } from '../../model';
import { READ_ONLY_NOTICE } from '../../data/store/listSession';
import type { DueCard } from '../../data/store/selectors';
import { HeldMark } from '../../ui/components/HeldMark';
import { NoticeAlert } from '../../ui/components/NoticeAlert';
import { EmptyState } from '../../ui/components/States';
import { formatDue } from '../../ui/dateFormat';
import { rowChrome, secondaryText, DEFAULT_LIST_COLOR } from '../../ui/theme';
import { useHeld } from '../conflicts/useHeldItems';
import type { HomeServices } from '../home/useHome';
import type { AccountSource } from '../sources';
import { TaskRow } from '../tasks/TaskRow';
import { CompletionCircle } from '../tasks/TaskRowControls';
import type { DetailsTarget } from '../tasks/details/TaskDetailsSheet';
import { useSmartRows } from './useSmartRows';
import { sectionsFor, type Section } from './sections';

type Remove = (listId: string, uid: string) => void;

// Mount the alert outside the lazy List so a swipe far down the list can always present it.
export function useResultDelete(account: AccountSource) {
  const [pending, setPending] = useState<{
    listId: string;
    uid: string;
    descendants: ReadonlySet<string>;
  }>();
  const [changed, setChanged] = useState(false);
  function remove(listId: string, uid: string, confirmed?: ReadonlySet<string>) {
    setPending(undefined);
    if (!account.lists().some((l) => l.id === listId) || !account.task(listId, uid)) {
      if (confirmed) setChanged(true);
      return;
    }
    const source = account.listSource(listId);
    const { ui, readOnly } = source.getSnapshot();
    // A refresh can replace a child without changing the number disclosed by the alert.
    const ids = descendantsOf(ui.tasks, uid);
    if (confirmed && (ids.length !== confirmed.size || ids.some((id) => !confirmed.has(id)))) {
      setChanged(true);
      return;
    }
    // Like the list screen: say why nothing was deleted (the list became read-only meanwhile).
    if (readOnly) return source.note(READ_ONLY_NOTICE);
    if (!confirmed && ids.length) {
      setPending({ listId, uid, descendants: new Set(ids) });
      return;
    }
    // Not a plain delete: the write skips a task the server reopened meanwhile (#24).
    source.deleteTasks([uid, ...ids], 'clear');
  }
  const count = pending?.descendants.size;
  const alert = changed ? (
    <NoticeAlert
      title="Deletion Cancelled"
      message="The reminder or its subtasks changed. Review the list before trying again."
      onDismiss={() => setChanged(false)}
    />
  ) : pending ? (
    <Alert
      title="Delete Reminder?"
      isPresented
      onIsPresentedChange={(shown) => {
        if (!shown) setPending(undefined);
      }}
    >
      <Alert.Trigger>
        <Text>{''}</Text>
      </Alert.Trigger>
      <Alert.Message>
        <Text>{`This will also delete ${count} subtask${count === 1 ? '' : 's'}.`}</Text>
      </Alert.Message>
      <Alert.Actions>
        <Button
          label="Cancel"
          role="cancel"
          testID="subtree-cancel"
          modifiers={[accessibilityLabel('Cancel')]}
          onPress={() => setPending(undefined)}
        />
        <Button
          label="Delete"
          role="destructive"
          testID="subtree-confirm"
          modifiers={[accessibilityLabel('Delete reminder and subtasks')]}
          onPress={() => remove(pending.listId, pending.uid, pending.descendants)}
        />
      </Alert.Actions>
    </Alert>
  ) : null;
  return { alert, remove };
}

export type CardAction = (card: DueCard, done: boolean) => void;

function CardRow({ card, action, held }: { card: DueCard; action: CardAction; held: boolean }) {
  const overdue = useDue(card.due, !!card.done)?.overdue;
  const caption = 'Board · ' + card.boardTitle + ' · ' + formatDue(card.due);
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

export function SearchResults({
  remove,
  query,
  services,
  details,
}: {
  remove: Remove;
  query: string;
  services: HomeServices;
  details: (target: DetailsTarget) => void;
}) {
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

export function Results({
  remove,
  results,
  services,
  details,
  card,
  add,
  search,
  inline,
  more,
}: {
  remove: Remove;
  results: ReturnType<typeof useSmartRows>;
  services: HomeServices;
  details: (target: DetailsTarget) => void;
  card?: CardAction;
  add?: (s: Section) => void;
  search?: boolean;
  inline?: boolean;
  /** Rows after the reminders (a tag view's Deck cards); when present, the view is not empty. */
  more?: ReactNode;
}) {
  const { account } = services;
  const { groups, rows } = results;
  const held = useHeld();
  const listInfo = (listId: string) => account.lists().find((l) => l.id === listId);
  const targets = new Map([...rows].map(([listId, list]) => [listId, indentTargets(list)]));
  return (
    <>
      {!more && !groups.some((group) => group.items.length > 0) ? (
        <EmptyState
          symbol={search ? 'magnifyingglass' : 'checklist'}
          title={search ? 'No Results' : 'No Reminders'}
          message={search ? 'Try another title, note or tag.' : 'There are no reminders here.'}
        />
      ) : null}
      {groups.map((group, index) => {
        const list = group.listId ? listInfo(group.listId) : undefined;
        const title = group.title ?? list?.name ?? 'Reminders';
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
