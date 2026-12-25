import {
  BottomSheet,
  List,
  Toolbar,
  ToolbarItem,
  ZStack,
} from '@expo/ui/swift-ui';
import {
  disabled,
  listStyle,
  navigationTitle,
  refreshable,
  scrollDismissesKeyboard,
  toolbarTitleDisplayMode,
} from '@expo/ui/swift-ui/modifiers';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { localDayOf, tagIndex } from '../../model';
import { errorCategory } from '../../data/errorText';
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
import { DueCardUnavailable } from './card';
import { defaultList } from './logic';
import { sectionsFor, type Section } from './sections';
import { Results, useResultDelete } from './Results';
import { useSmartNotices } from './useSmartNotices';
import { clearCompleted } from './clearCompleted';
import { SmartConfirm } from './SmartConfirm';
import { SmartMenu } from './SmartMenu';
import { SmartEditor } from './SmartEditor';
import { TaggedCards, useTaggedCards, type TagDeck } from './TaggedCards';
import { useSmartRows } from './useSmartRows';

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
  const { store, meta, sync } = services;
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
  const notices = useSmartNotices(
    local.queue,
    (id) => setLocal((l) => ({ ...l, queue: l.queue.filter((e) => e.id !== id) })),
    store,
    account,
    !!details,
  );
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
  // Pull-to-refresh, More → Refresh and Retry: like the list screen, a full sync pass (it reads
  // every list before sending), then the writes the server refused are sent again.
  async function refresh() {
    try {
      if (!(await results.finish())) return;
      setDismissed(undefined);
      await Promise.all([sync.run({ full: true }).then(() => store.flush({ retry: true })), tagged.reload()]);
      setNow(new Date());
    } catch (err) {
      // Offline is silent: the results show what the device has.
      if (errorCategory(err) !== 'offline') setError('Could not refresh this list. Try again.');
    }
  }
  async function run(action: () => Promise<void>) {
    if (locked || !guard.begin()) return;
    try {
      if (!(await results.finish())) return;
      setBusy(true);
      await action();
    } catch (error) {
      // Offline is silent: what could be done was done or queued.
      if (errorCategory(error) === 'offline') return;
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
      const stop = await clearCompleted(store, choice);
      if (stop) setError(stop);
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

  const showBubble = !locked && url && (today || scheduled || all);
  return (
    <Toolbar modifiers={[navigationTitle(titleInBar ? title : ''), toolbarTitleDisplayMode('inline')]}>
      {active ? (
        <Toolbar.Content>
          <ToolbarItem placement="topBarTrailing">
            <SmartMenu
              locked={locked}
              inline={inline}
              show={show}
              tags={tags}
              tagKey={key}
              kind={{ tag, all, completed }}
              hasDefinition={!!definition}
              tagChoices={tagIndex(account.tasks).map((t) => t.tag)}
              refresh={() => void refresh()}
              run={run}
              setInline={setInline}
              setShow={setShow}
              setTags={setTags}
              setConfirm={setConfirm}
              edit={() => setEditor(true)}
            />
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
        <SmartConfirm
          choice={confirm}
          cancel={() => setConfirm(undefined)}
          confirm={() => void remove()}
        />
        {resultDelete.alert}
        <NoticeAlert title="Reminders" {...notices} />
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
