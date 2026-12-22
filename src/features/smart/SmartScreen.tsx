import {
  Alert,
  BottomSheet,
  Button,
  List,
  Menu,
  Text,
  Toggle,
  Toolbar,
  ToolbarItem,
  ZStack,
} from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  disabled,
  listStyle,
  navigationTitle,
  refreshable,
  scrollDismissesKeyboard,
  toolbarTitleDisplayMode,
} from '@expo/ui/swift-ui/modifiers';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { AccountSnapshot, AccountStore } from '../../data/accountStore';
import { localDayOf, tagIndex } from '../../model';
import type { DueItem } from '../../data/dueItems';
import type { SmartListDefinition } from '../../data/local';
import { AddBubble, AddBubbleInset } from '../../ui/components/AddBubble';
import { ListHeading, useTitleInBar } from '../../ui/components/ListHeading';
import { NoticeAlert } from '../../ui/components/NoticeAlert';
import { LoadingState, ErrorBanner } from '../../ui/components/States';
import { DEFAULT_LIST_COLOR } from '../../ui/theme';
import type { HomeServices } from '../home/useHome';
import { runLeading } from '../deck/board';
import { TaskDetailsSheet, type DetailsTarget } from '../tasks/details/TaskDetailsSheet';
import { clearIds, clearVerified } from '../tasks/listLogic';
import { ages } from '../tasks/TaskListToolbar';
import { DueCardUnavailable } from './card';
import { defaultList } from './logic';
import { sectionsFor, type Section } from './sections';
import { Results, useResultDelete } from './Results';
import { SmartEditor } from './SmartEditor';
import { TaggedCards, useTaggedCards, type TagDeck } from './TaggedCards';
import { useSmartRows } from './useSmartRows';

type Shown = { message: string | undefined; eventKey?: string };

// Controller instances get ids: a list that leaves and returns under the same URL has a new
// controller whose notice ids start over, so the URL and notice id alone are ambiguous (FX6 I3).
const instances = new WeakMap<object, number>();
let instanceSeq = 0;
function instanceOf(controller: object) {
  let id = instances.get(controller);
  if (id === undefined) instances.set(controller, (id = ++instanceSeq));
  return id;
}

/**
 * The next one-off notice: this screen's own messages, then a list's queued notice, then the
 * account's (move) notice. Each carries its event's identity, so OK acknowledges only the event
 * the open alert shows, even if another one arrives meanwhile (FX3 NoticeAlert queue).
 */
function nextNotice(
  local: readonly { id: number; message: string }[],
  store: AccountStore,
  account: AccountSnapshot,
): Shown {
  if (local[0]) return { message: local[0].message, eventKey: JSON.stringify(['local', local[0].id]) };
  for (const { url } of account.lists) {
    const controller = store.controllerFor(url);
    const { notice, noticeId } = controller.getSnapshot();
    if (notice !== undefined) {
      return { message: notice, eventKey: JSON.stringify(['list', noticeId, url, instanceOf(controller)]) };
    }
  }
  if (account.notice !== undefined) {
    return { message: account.notice, eventKey: JSON.stringify(['account', account.noticeId]) };
  }
  // Always keyed: an open alert keeps its event even when nothing is queued any more.
  return { message: undefined, eventKey: 'none' };
}

function actionGuard() {
  let pending = false;
  return {
    begin() {
      if (pending) return false;
      pending = true;
      return true;
    },
    end() {
      pending = false;
    },
  };
}

export function SmartScreen({
  services,
  route,
  active,
  close,
  card,
  deck,
}: {
  services: HomeServices;
  route: string;
  active: boolean;
  close: () => void;
  card: (item: DueItem, done: boolean) => Promise<void>;
  /** Deck access for a tag view, which also lists the cards carrying a label of that name. */
  deck?: TagDeck;
}) {
  const { store, meta } = services;
  const account = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [now, setNow] = useState(() => new Date());
  const [definition, setDefinition] = useState<SmartListDefinition>();
  const [inline, setInline] = useState(false);
  const [show, setShow] = useState(false);
  const [details, setDetails] = useState<DetailsTarget | null>(null);
  const [editor, setEditor] = useState(false);
  const [confirm, setConfirm] = useState<number | 'delete'>();
  // This screen's own messages; ids never repeat, so a stale acknowledgement clears nothing.
  const [local, setLocal] = useState<{ seq: number; queue: { id: number; message: string }[] }>({ seq: 0, queue: [] });
  const errors = local.queue;
  const setError = useCallback((message: string) => {
    setLocal(({ seq, queue }) => ({ seq: seq + 1, queue: [...queue, { id: seq + 1, message }] }));
  }, []);
  const [dismissed, setDismissed] = useState<string>();
  const [tags, setTags] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [guard] = useState(actionGuard);
  const { titleInBar, onHeadingGeometry } = useTitleInBar();
  const key = route.slice(route.indexOf(':') + 1);
  const tag = route.startsWith('tag:');
  const custom = route.startsWith('custom:');
  const all = route === 'smart:All';
  const completed = route === 'smart:Completed';
  const today = route === 'smart:Today';
  const scheduled = route === 'smart:Scheduled';
  const title =
    definition?.name ?? (custom ? 'Smart List' : tag ? [key, ...tags].map((t) => '#' + t).join(' ') : key);
  const url = defaultList(account.lists);
  const accent =
    definition?.color ??
    (scheduled ? '#FF3B30' : completed ? '#8E8E93' : all ? '#48484A' : DEFAULT_LIST_COLOR);
  const resultDelete = useResultDelete(store);
  const sections = (lingering?: ReadonlySet<string>) =>
    sectionsFor(route, account, now, show, definition?.filter, tags, lingering);
  const results = useSmartRows(store, all ? { tree: sections } : sections());
  const tagged = useTaggedCards(tag ? deck : undefined, [key, ...tags]);
  const locked = account.moving || !!details || editor || busy || !active;
  useEffect(() => {
    if (!custom) return;
    let current = true;
    meta
      .getSmartLists()
      .then((lists) => {
        if (!current) return;
        const item = lists.find((l) => l.id === key);
        if (item) setDefinition(item);
        else close();
      })
      .catch(() => setError('Could not load this Smart List.'));
    return () => {
      current = false;
    };
  }, [custom, meta, key, close, setError]);
  useEffect(() => {
    if (!active) return;
    const tick = () => setNow(new Date());
    const immediate = setTimeout(tick, 0);
    const timer = setInterval(tick, 60000);
    return () => {
      clearTimeout(immediate);
      clearInterval(timer);
    };
  }, [active]);
  // Pull-to-refresh, More → Refresh and Retry: like the list screen, send pending writes (refused
  // ones too) first, then read every list.
  async function refresh() {
    try {
      if (!(await results.finish())) return;
      setDismissed(undefined);
      await Promise.all([store.sync(), tagged.reload()]);
      setNow(new Date());
    } catch {
      setError('Could not refresh this list. Try again.');
    }
  }
  async function run(action: () => Promise<void>) {
    if (locked || !guard.begin()) return;
    try {
      if (!(await results.finish())) return;
      setBusy(true);
      await action();
    } catch (error) {
      if (error instanceof DueCardUnavailable) {
        await store.refreshDueItems();
        setError('This card was deleted or moved to another board.');
      } else {
        setError('Could not finish this action. Refresh and try again.');
      }
    } finally {
      guard.end();
      setBusy(false);
    }
  }
  async function remove() {
    const choice = confirm;
    setConfirm(undefined);
    if (choice === undefined) return;
    await run(async () => {
      if (choice === 'delete') {
        const lists = await meta.getSmartLists();
        await meta.setSmartLists(lists.filter((l) => l.id !== key));
        close();
        return;
      }
      const timestamp = new Date();
      const candidates = store.getSnapshot().lists.flatMap((list) => {
        const snap = store.controllerFor(list.url).getSnapshot();
        if (snap.readOnly) return [];
        const ids = clearIds(snap.ui.tasks, choice, timestamp);
        return ids.length ? [{ list, snap, ids }] : [];
      });
      for (const { list, snap, ids } of candidates) {
        if (snap.reserved || (snap.refusedEdit && ids.includes(snap.refusedEdit.uid))) {
          setError('Open ' + list.displayName + ' and resolve unsaved edits before clearing reminders.');
          return;
        }
      }
      let firstStop: string | undefined;
      for (const { list, ids } of candidates) {
        await clearVerified(store.controllerFor(list.url), ids, message => {
          firstStop ??= message;
        });
      }
      if (firstStop) setError(firstStop);
    });
  }
  function add(section: Section) {
    const target = section.listUrl ?? url;
    if (!locked && target) results.add(target, section);
  }
  const message =
    account.error ||
    Object.values(account.listErrors)[0] ||
    (today || scheduled ? account.dueItemsError : undefined);

  const destructive = confirm === 'delete' ? 'Delete Smart List' : 'Clear Completed';
  const showBubble = !locked && url && (today || scheduled || all);
  return (
    <Toolbar modifiers={[navigationTitle(titleInBar ? title : ''), toolbarTitleDisplayMode('inline')]}>
      {active ? (
        <Toolbar.Content>
          <ToolbarItem placement="topBarTrailing">
            <Menu
              label="More"
              systemImage="ellipsis"
              testID="more-menu"
              modifiers={[accessibilityLabel('More'), disabled(locked)]}
            >
              <Button
                label="Refresh"
                systemImage="arrow.clockwise"
                testID="smart-refresh"
                modifiers={[accessibilityLabel('Refresh')]}
                onPress={() => void refresh()}
              />
              <Button
                label={inline ? 'Done' : 'Edit Titles'}
                testID="smart-edit-titles"
                modifiers={[accessibilityLabel(inline ? 'Done' : 'Edit Titles')]}
                onPress={() => void run(async () => setInline(!inline))}
              />
              {tag
                ? [...new Set([...tags, ...tagIndex(account.tasks).map((t) => t.tag)])]
                    .filter((t) => t.toLowerCase() !== key.toLowerCase())
                    .map((t, i) => {
                      const selected = tags.includes(t);
                      return (
                        <Button
                          key={t}
                          testID={'also-tag-' + i}
                          label={(selected ? '✓ ' : '') + '#' + t}
                          modifiers={[accessibilityLabel((selected ? 'Remove tag ' : 'Also match tag ') + t)]}
                          onPress={() =>
                            void run(async () =>
                              setTags(selected ? tags.filter((v) => v !== t) : [...tags, t]),
                            )
                          }
                        />
                      );
                    })
                : null}
              {all ? (
                <Toggle
                  label="Show Completed"
                  testID="smart-show"
                  isOn={show}
                  onIsOnChange={(value) => void run(async () => setShow(value))}
                />
              ) : null}
              {completed ? (
                <Menu
                  label="Clear…"
                  systemImage="trash"
                  testID="clear-completed"
                  modifiers={[accessibilityLabel('Clear completed reminders')]}
                >
                  {ages.map((label, i) => (
                    <Button
                      key={label}
                      label={label}
                      role="destructive"
                      testID={'clear-' + i}
                      modifiers={[accessibilityLabel(label)]}
                      onPress={() => void run(async () => setConfirm([0, 1, 6, 12][i]))}
                    />
                  ))}
                </Menu>
              ) : null}
              {definition ? (
                <Button
                  label="Edit Smart List"
                  testID="smart-edit"
                  modifiers={[accessibilityLabel('Edit Smart List')]}
                  onPress={() => void run(async () => setEditor(true))}
                />
              ) : null}
              {definition ? (
                <Button
                  label="Delete Smart List"
                  role="destructive"
                  testID="smart-delete"
                  modifiers={[accessibilityLabel('Delete Smart List')]}
                  onPress={() => void run(async () => setConfirm('delete'))}
                />
              ) : null}
            </Menu>
          </ToolbarItem>
        </Toolbar.Content>
      ) : null}
      <ZStack alignment="bottomTrailing">
        {results.bindings}
        <List
          modifiers={[
            listStyle('plain'),
            scrollDismissesKeyboard('interactively'),
            disabled(locked),
            refreshable(refresh),
          ]}
        >
          <ListHeading title={title} color={accent} onGeometry={onHeadingGeometry} />
          {message && message !== dismissed ? (
            <ErrorBanner message={message} onRetry={refresh} onDismiss={() => setDismissed(message)} />
          ) : null}
          {/* Lists with refused writes (Retry resends them; Revert is on the list screen). */}
          {account.refusedLists.map(({ url, message: refusal }, i) => (
            <ErrorBanner key={url} testID={'refused-list-' + i} message={refusal} onRetry={refresh} />
          ))}
          {account.loading || busy ? <LoadingState /> : null}
          <Results
            remove={resultDelete.remove}
            inline={inline}
            results={results}
            services={services}
            details={setDetails}
            card={(item, done) => void run(() => card(item, done))}
            add={(all || scheduled) && url ? add : undefined}
            more={deck && tagged.cards.length ? (
              <TaggedCards cards={tagged.cards} boards={tagged.boards} controllers={tagged.controllers}
                open={deck.open}
                onLead={(controller, item, action) => void run(async () => {
                  runLeading(controller, item.id, action);
                  await controller.flush();
                  await store.refreshDueItems();
                })} />
            ) : undefined}
          />
          {showBubble ? <AddBubbleInset /> : null}
        </List>
        {showBubble ? (
          <AddBubble
            testID="smart-add"
            color={accent}
            label="New Reminder"
            onPress={() => {
              const instant = new Date();
              setNow(instant);
              const day = localDayOf(instant);
              add(
                all
                  ? { id: url, listUrl: url, items: [] }
                  : today
                    ? { id: 'allDay', day, title: 'All-Day', items: [] }
                    : { id: day, day, title: 'Today', items: [] },
              );
            }}
          />
        ) : null}
        <Alert
          title={destructive + '?'}
          isPresented={confirm !== undefined}
          onIsPresentedChange={(shown) => {
            if (!shown) setConfirm(undefined);
          }}
        >
          <Alert.Trigger>
            <Text>{''}</Text>
          </Alert.Trigger>
          <Alert.Message>
            <Text>
              {confirm === 'delete'
                ? 'Your reminders will stay in their lists.'
                : 'Permanently delete completed reminders in writable lists · ' +
                  ages[[0, 1, 6, 12].indexOf(Number(confirm))]}
            </Text>
          </Alert.Message>
          <Alert.Actions>
            <Button
              label="Cancel"
              role="cancel"
              testID="smart-cancel"
              modifiers={[accessibilityLabel('Cancel')]}
              onPress={() => setConfirm(undefined)}
            />
            <Button
              label={destructive}
              role="destructive"
              testID="smart-confirm"
              modifiers={[accessibilityLabel(destructive)]}
              onPress={() => void remove()}
            />
          </Alert.Actions>
        </Alert>
        {resultDelete.alert}
        <NoticeAlert
          title="Reminders"
          {...(details ? { message: undefined, eventKey: 'none' } : nextNotice(errors, store, account))}
          onDismiss={(key) => {
            if (key === 'none') return;
            const [source, id, url, instance] = JSON.parse(key) as [string, number | undefined, string?, number?];
            if (source === 'local') setLocal((l) => ({ ...l, queue: l.queue.filter((e) => e.id !== id) }));
            else if (source === 'list' && url && store.isBrowseable(url)) {
              // Only the controller that raised the notice; a replacement's notices stay unseen.
              const controller = store.controllerFor(url);
              if (instanceOf(controller) === instance) controller.clearNotice(id);
            }
            else if (source === 'account') store.clearNotice(id);
          }}
        />
        <TaskDetailsSheet env={services} target={details} onClose={() => setDetails(null)}
          onUnavailable={setError} />
        <BottomSheet
          isPresented={editor}
          onIsPresentedChange={(shown) => {
            if (!shown) setEditor(false);
          }}
        >
          {editor ? (
            <SmartEditor
              services={services}
              item={definition}
              close={() => setEditor(false)}
              saved={(next) => {
                setDefinition(next);
                setEditor(false);
              }}
            />
          ) : null}
        </BottomSheet>
      </ZStack>
    </Toolbar>
  );
}
