import { Row, Text } from '@expo/ui/jetpack-compose';
import { clickable, fillMaxSize, semantics, testID } from '@expo/ui/jetpack-compose/modifiers';
import { Children, isValidElement, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactElement } from 'react';

import { ReorderableList, spoken } from '../../../modules/forgor-compose';
import type { DueCard } from '../../data/store/selectors';
import { indentTargets, taskKey, type TaskItem } from '../../model';
import { Dialog } from '../../ui/components/Dialog';
import { Glyph } from '../../ui/components/Glyph';
import { NoticeAlert } from '../../ui/components/NoticeAlert';
import { EmptyState } from '../../ui/components/States';
import { formatDue } from '../../ui/dateFormat';
import { ScreenEnd } from '../../ui/Screen';
import { DEFAULT_LIST_COLOR, rowChrome, useColors } from '../../ui/theme';
import { useHeld } from '../conflicts/useHeldItems';
import { useDue } from '../deck/useDue';
import type { AccountSource } from '../sources';
import { useRevealed } from '../tasks/list/useRevealed';
import { useStableCalls } from '../tasks/list/useStableCalls';
import { rowsAround, type RowsAround } from '../tasks/rowsAround';
import { TaskRow } from '../tasks/TaskRow';
import { SMALL } from '../tasks/TaskRowDetails';
import type { TaskRowProps } from '../tasks/rowProps';
import type { RowActions } from '../tasks/useRowActions';
import { CardRow } from './CardRow';
import { SectionHeading } from './SectionHeading';
import { sectionsFor, type Section } from './sections';
import {
  cardCaption, emptyResults, sectionHeading, subtreeMessage, type CardAction, type Remove, type ResultsProps, type SearchResultsProps,
} from './smartProps';
import { useNewestEdit } from './useNewestEdit';
import { useResultDeletion } from './useResultDeletion';
import { useSmartRows } from './useSmartRows';

/** Deleting from the results, and its questions, which go anywhere in the screen. */
export function useResultDelete(account: AccountSource) {
  const { remove, question, changed, dismissChanged } = useResultDeletion(account);
  const alert = changed ? (
    <NoticeAlert title="Deletion Cancelled" message="The reminder or its subtasks changed. Review the list before trying again."
      onDismiss={dismissChanged} />
  ) : question ? (
    <Dialog isPresented title="Delete Reminder?" message={subtreeMessage(question.count)} onDismiss={question.cancel}
      confirm={{ label: 'Delete', role: 'destructive', testID: 'subtree-confirm', accessibilityLabel: 'Delete reminder and subtasks', onPress: question.confirm }}
      cancel={{ label: 'Cancel', testID: 'subtree-cancel', onPress: question.cancel }} />
  ) : null;
  return { alert, remove };
}

/** A dated card in Today or Scheduled. */
function DueCardRow({ card, action, held }: { card: DueCard; action: CardAction; held: boolean }) {
  const { onSurfaceVariant, error } = useColors();
  const overdue = useDue(card.due, !!card.done)?.overdue;
  const caption = cardCaption(card, formatDue(card.due));
  return (
    <CardRow id={card.cardId} testID={'due-card-' + card.cardId} title={card.title} label={card.title + ', ' + caption} done={false}
      color={DEFAULT_LIST_COLOR} held={held} onToggle={() => action(card, true)} onOpen={() => action(card, false)}>
      <Row verticalAlignment="center" horizontalArrangement={{ spacedBy: 6 }}>
        <Glyph name="rectangle.stack" size={16} tint={DEFAULT_LIST_COLOR} />
        <Text color={overdue ? error : onSurfaceVariant} style={SMALL}>{caption}</Text>
      </Row>
    </CardRow>
  );
}

interface RowCalls {
  submit(listId: string, ...of: Parameters<RowActions['submitTitle']>): ReturnType<RowActions['submitTitle']>;
  toggle(listId: string, uid: string, completed: boolean): void;
  remove: Remove;
  /** A tap on a title: its details, or `edit`. */
  open(listId: string, uid: string, edit: boolean): void;
}

/**
 * A reminder in the results. It gives `TaskRow` the same functions as long as it is the same reminder. They
 * belong to its list: the title field still calls those of a list that a tap has left (`TitleLines`).
 */
function ResultRow({ listId, base, calls, edit, ...props }: {
  listId: string;
  /** The actions of the reminder's list. */
  base: RowActions;
  calls: RowCalls;
  /** A tap on the title edits it. */
  edit: boolean;
  around?: RowsAround;
  onType(): void;
} & Omit<TaskRowProps, 'actions' | 'titleAction' | 'onInfo'>) {
  const { uid, task } = props.row;
  const actions = useMemo((): RowActions => ({
    ...base,
    submitTitle: (...of) => calls.submit(listId, ...of),
    toggleCompleted: (id, completed) => calls.toggle(listId, id, completed),
    remove: id => calls.remove(listId, id),
  }), [base, calls, listId]);
  const onInfo = useMemo(() => (id: string) => calls.open(listId, id, false), [calls, listId]);
  const titleAction = useMemo(() => ({
    label: (edit ? 'Edit ' : 'Open ') + (task.title || 'reminder'),
    onPress: () => calls.open(listId, uid, edit),
  }), [calls, listId, uid, edit, task.title]);
  return <TaskRow {...props} actions={actions} titleAction={titleAction} onInfo={onInfo} />;
}

/** A row of the list: something around the results, or a heading, a reminder or a card. */
type ResultItem =
  | { kind: 'element'; key: string; element: ReactElement }
  | { kind: 'section'; key: string; index: number; group: Section }
  | { kind: 'task'; key: string; item: TaskItem; group: Section }
  | { kind: 'card'; key: string; card: DueCard };

/** The results as rows. A card without anything to do with it isn't shown, nor a reminder whose list isn't ready. */
function resultItems({ groups, props }: ResultsProps['results'], hasCards: boolean): ResultItem[] {
  return groups.flatMap((group, index): ResultItem[] => [
    { kind: 'section', key: 'section:' + group.id, index, group },
    ...group.items.flatMap((item): ResultItem[] => {
      if (item.kind === 'deck') return hasCards ? [{ kind: 'card', key: item.key, card: item.card }] : [];
      return props(item, group) ? [{ kind: 'task', key: item.key, item, group }] : [];
    }),
  ]);
}

const elementItem = (key: string, element: ReactElement): ResultItem => ({ kind: 'element', key, element });

/**
 * The results of a smart list, a tag or a search. Unlike on iOS it is the scrolling list itself, with what is
 * `above` them as its first rows. Every element of `more` is a row, too.
 */
export function Results({
  remove, results, services, details, card, add, search, inline, more, above = [], query, bottomInset = 0, onFirstRowVisibleChange,
}: ResultsProps & {
  /** Each needs a key. */
  above?: readonly ReactElement[];
  /** What was searched for. With another one the list is back at its top. */
  query?: string;
  /** Kept free below the last row for the + button. */
  bottomInset?: number;
  onFirstRowVisibleChange?(visible: boolean): void;
}) {
  const { account } = services;
  const { rows, hierarchical } = results;
  const { onSurface, error } = useColors();
  const held = useHeld();
  const lists = new Map(account.lists().map(list => [list.id, list]));
  const targets = new Map([...rows].map(([listId, list]) => [listId, indentTargets(list)]));

  const found = resultItems(results, !!card);
  const rest = Children.toArray(more).filter(isValidElement);
  const elements = (list: readonly ReactElement[]) => list.map(element => elementItem('around:' + element.key, element));
  const data: ResultItem[] = [
    ...elements(above),
    ...(rest.length || found.some(item => item.kind !== 'section') ? [] : [elementItem('empty', <EmptyState {...emptyResults(search)} />)]),
    ...found,
    ...elements(rest),
    elementItem('end', <ScreenEnd />),
  ];

  const { listId, latest: latestList, moveTo } = useNewestEdit(account);
  const ui = listId !== undefined && lists.has(listId) ? account.listSource(listId).getSnapshot().ui : undefined;
  const editedKey = listId !== undefined && ui?.editingUid !== undefined ? taskKey(listId, ui.editingUid) : undefined;
  const edited = found.find(item => item.kind === 'task' && item.key === editedKey);
  const around = edited && ui ? rowsAround(rows.get(listId!) ?? [], ui, hierarchical ? 'row' : 'flat') : undefined;
  const { list, onType, onUserScroll } = useRevealed(edited?.key);

  const shownQuery = useRef(query);
  const [{ key: first }] = data;
  useEffect(() => {
    if (query === shownQuery.current) return;
    shownQuery.current = query;
    void list.current?.scrollToKey(first);
  }, [query, first, list]);

  // The row that was edited last in each list: a new one that Return has made belongs after it.
  const [last] = useState(() => new Map<string, ResultItem>());
  const latest = useRef(found);
  useLayoutEffect(() => {
    latest.current = found;
    if (edited) last.set(listId!, edited);
  });
  const actionsOf = (item: ResultItem | undefined, id: string) =>
    (item?.kind === 'task' ? results.props(item.item, item.group)?.actions : undefined) ?? results.actionsOf(id);
  const calls: RowCalls = useStableCalls({
    submit: (id, uid, title, orAdd) => actionsOf(last.get(id), id)?.submitTitle(uid, title, orAdd),
    toggle: (id, uid, completed) => actionsOf(latest.current.find(item => item.key === taskKey(id, uid)), id)?.toggleCompleted(uid, completed),
    remove,
    open(id, uid, edit) {
      if (edit) {
        const { editingUid } = account.listSource(id).getSnapshot().ui;
        const other = latestList();
        if (editingUid === uid && other !== undefined && other !== id) {
          // Two taps before anything was drawn: the field never left this row, and the other one's edit ends unseen.
          moveTo(id);
          const { ui: left } = account.listSource(other).getSnapshot();
          const actions = results.actionsOf(other);
          if (left.editingUid !== undefined) {
            actions?.blurTitle(left.editingUid, actions.drafts.get(left.editingUid) ?? left.tasks[left.editingUid]?.title ?? '');
          }
        }
        results.actionsOf(id)?.startEditing(uid);
      } else void results.finish().then(isDone => { if (isDone && account.task(id, uid)) details({ listId: id, uid }); });
    },
  } satisfies RowCalls);

  const renderItem = (item: ResultItem) => {
    switch (item.kind) {
      case 'element': return item.element;
      case 'card': return <DueCardRow card={item.card} action={card!} held={held.card(item.card.boardId, item.card.cardId)} />;
      case 'section': {
        const { group, index } = item;
        const { title, color, plus } = sectionHeading(group, group.listId ? lists.get(group.listId) : undefined, !!add);
        return (
          <SectionHeading title={title} testID={'section-title-' + index}
            color={group.listId && lists.has(group.listId) ? color : group.id === 'overdue' ? error as string : onSurface as string}
            add={add && plus ? { testID: 'section-add-' + index, color, onPress: () => add(group) } : undefined} />
        );
      }
      case 'task': {
        const { listId: id, hasChildren, task: { uid } } = item.item;
        const base = results.actionsOf(id)!;
        const isEditing = item === edited;
        return (
          <ResultRow listId={id} base={base} calls={calls} edit={!!inline && !base.readOnly} row={results.props(item.item, item.group)!.row}
            isEditing={isEditing} around={isEditing ? around : undefined} onType={onType} listName={lists.get(id)?.name}
            canIndent={hasChildren !== undefined && !!targets.get(id)?.has(uid)} held={held.task(id, uid)} />
        );
      }
    }
  };

  return (
    <ReorderableList ref={list} data={data} keyExtractor={item => item.key} renderItem={renderItem} editing={edited?.key}
      estimatedItemSize={64} contentPadding={{ bottom: bottomInset }} onFirstRowVisibleChange={onFirstRowVisibleChange}
      onUserScroll={onUserScroll} modifiers={[testID('results'), fillMaxSize()]} />
  );
}

/** Home's results: every reminder that has all words of the query. Fills the screen below the search field. */
export function SearchResults({ remove, query, services, details }: SearchResultsProps) {
  const { account } = services;
  const { error } = useColors();
  const tasks = useSyncExternalStore(account.subscribe, account.tasks);
  const results = useSmartRows(account, sectionsFor('search:' + query, { tasks, dueItems: [] }, new Date(), true), query);
  const notice = account.lists().map(l => account.listSource(l.id)).find(source => source.getSnapshot().notice);
  const message = notice?.getSnapshot().notice;
  return (
    <>
      {results.bindings}
      <Results remove={remove} results={results} services={services} details={details} search query={query}
        above={notice && message ? [
          <Text key="notice" color={error} style={{ typography: 'bodyMedium' }} modifiers={[
            testID('search-notice'), semantics({ contentDescription: message + ' · Dismiss' }), spoken({ button: true }),
            clickable(() => notice.clearNotice()), ...rowChrome(12),
          ]}>
            {message}
          </Text>,
        ] : undefined} />
    </>
  );
}
