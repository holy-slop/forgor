import { readFileSync, writeFileSync } from 'node:fs';
import { act, useImperativeHandle, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { AppState } from 'react-native';
import { createRoot } from 'test-renderer';

import { ReorderableList, type RowAbove, type TitleEvent, type TitleFieldProps } from '../../../../modules/forgor-compose';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { createList } from '../../../data/store/lists';
import { MemorySyncStore } from '../../../data/sync/store';
import { Workspace } from '../../../data/workspace';
import { createBoard } from '../../../data/store/boards';
import type { BoardSession } from '../../../data/store/boardSession';
import { localDayOf, type VisibleRow } from '../../../model';
import { CardTitles } from '../../deck/cardTitles';
import { CardTitle, useCardEntry } from '../../deck/CardEntry';
import { sectionsFor, type Pin, type Section } from '../../smart/sections';
import { brokenText } from '../../../ui/lineEdit';
import { useSmartRows } from '../../smart/useSmartRows';
import { accountSourceOf, type AccountSource } from '../../sources';
import { EditableTitle } from '../EditableTitle';
import type { LatestList } from '../handoffTypes';
import { useListRows } from '../list/useListRows';
import { rowsAround } from '../rowsAround';
import type { TitleLines } from '../titleLines';
import { useKeyboardHandoff } from '../useKeyboardHandoff';
import { useRowActions } from '../useRowActions';

/*
 * Typing while JavaScript is stalled must store what it stores when JavaScript answers every key at once.
 * The app's JavaScript and store are the real ones, the native field is a port of TitleLines.kt.
 *
 * Every call to the port in the fixed cases, and in some random ones, is also kept in titleCases.txt, with
 * its answer, and TitleCasesTest.kt replays that file on the Kotlin. So the port can't drift from it
 * unnoticed. After a change to both: `UPDATE_TITLE_CASES=1 npx jest --selectProjects android titleTyping`.
 */

const ZWSP = '\u200B';
const CASES = 'modules/forgor-compose/android/src/test/resources/titleCases.txt';

const characters = (text: string) => [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(text)].map(c => c.segment);

/** What Android's Backspace leaves: an emoji goes as a whole, however it is made up, and else one code point. */
function backspace(text: string) {
  const last = characters(text).at(-1) ?? '';
  return text.slice(0, text.length - (/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u.test(last) ? last : [...last].at(-1) ?? '').length);
}

/** Keys that put more than a letter in: a word with its Return, and pasted lines. */
const PASTES: Record<string, string> = { '1': 'w\n', '2': 'k\n l\n', '3': '\nm\r\n\r\nn\no' };
/** The same, typed. In a blank row the blank line that the paste starts with is none, where Return would end editing. */
function asTyped(keys: string) {
  let typed = '';
  /** How many characters the row has, and those above it that Backspace leads to. A row of the list has enough of them. */
  let rows = [Infinity];
  const press = (key: string) => {
    typed += key;
    const row = rows.length - 1;
    if (key === '|') rows.push(0);
    else if (key === '+') rows = [Infinity, 0];
    else if (/[A-Z]/.test(key)) rows = [Infinity];
    else if (key === '<' && rows[row] === 0) rows.length = Math.max(row, 1);
    else if (key === '<') rows[row]--;
    else if (key === '~') rows[row] &&= Math.max(rows[row], 3);
    else rows[row]++;
  };
  for (const key of characters(keys)) {
    if (key === '3' && rows.at(-1) !== 0) press('|');
    characters(({ '1': 'w|', '2': 'k|l', '3': 'm|n|o' } as Record<string, string>)[key] ?? key).forEach(press);
  }
  return typed;
}

/** Written into titleCases.txt instead of a uid, which is another one every time. */
let mockNames = new Map<string, string>();
const nameOf = (id: string) => {
  if (id.startsWith('+') || id.length === 1) return id;
  if (!mockNames.has(id)) mockNames.set(id, 'new' + mockNames.size);
  return mockNames.get(id)!;
};

/** The newest one, to look up which reminders the field's new rows have become. */
let mockLines: TitleLines;
jest.mock('../titleLines', () => {
  const actual = jest.requireActual('../titleLines');
  class TitleLines extends actual.TitleLines {
    constructor(onChange: () => void) {
      super(onChange);
      mockLines = this as never;
    }
  }
  return { ...actual, TitleLines };
});

/** The title that the field showed in a row when the user left it, unless it was blank. */
let mockSeen: { lines: TitleLines; id: string; title: string; isOpen?: boolean; isDeleted?: boolean }[] = [];
const mockUidOf = ({ lines, id }: { lines: TitleLines; id: string }) => lines['made'].get(id) ?? id;

/** The rows of the board on the screen. */
let mockBoard: CardTitles;
jest.mock('../../deck/cardTitles', () => {
  const actual = jest.requireActual('../../deck/cardTitles');
  return { ...actual, CardTitles: class extends actual.CardTitles {
    constructor(session: unknown) {
      super(session);
      mockBoard = this as never;
    }
  } };
});

let mockPins: readonly Pin[] = [];
jest.mock('../../smart/sections', () => {
  const actual = jest.requireActual('../../smart/sections');
  return { ...actual, pinRows: (groups: Section[], pins: Pin[], lookup: unknown) => actual.pinRows(groups, mockPins = pins, lookup) };
});

interface Row {
  id: string;
  title: string;
  /** The title it has stored. None: it is new. */
  saved: string;
  /** It has subtasks, so Backspace doesn't delete it. */
  isKept: boolean;
  isNextHere: boolean;
  staysHere: boolean;
  /** `null` in a list: rows the field knows nothing about. */
  above: (Row | null)[];
  next?: (Row | null)[];
  kept?: (Row | null)[];
}
type Place = { move: number; line: number };

/** TitleLines.kt, line by line, and what TitleFieldView does with it. The caret is always at the end. */
class NativeField {
  private n = 0;
  private place: Place = { move: -1, line: 0 };
  private row: Row | null = null;
  private arrived = '';
  private isStuck = false;
  private named: Place = { move: -1, line: 0 };
  private log: TitleEvent[] = [];

  holds = '';
  events: TitleEvent[] = [];
  props!: TitleFieldProps;
  /** The props JavaScript has sent, which take a moment to arrive. */
  private waiting?: TitleFieldProps;
  private isMounted = false;
  /** The last key was a Backspace, and it is held. */
  private wasBackspace = false;
  private isHeld = false;
  /** Backspaces into a row the field doesn't know. */
  ignored = 0;
  /** Backspaces in a card's emptied title. */
  asked = 0;
  private readonly lines = mockLines;
  constructor(private readonly trace: string[]) {
    trace.push('field');
  }

  private get text() { return this.row?.title ?? ''; }
  private get held() { return this.text || ZWSP; }
  private get isAnswered() { return this.place.move === this.named.move && this.place.line === this.named.line; }
  private get shown() {
    if (this.isAnswered) return undefined;
    return this.log.find(e => e.move === this.named.move && e.line === this.named.line)?.text ?? '';
  }
  private event(n: number, kind: TitleEvent['kind'], to: string | null = null): TitleEvent {
    return { n, ...this.place, kind, row: this.row?.id ?? null, text: this.text, to };
  }
  private tell(kind: TitleEvent['kind'], to?: string | null) {
    const event = this.event(++this.n, kind, to);
    if (kind === 'return' || kind === 'up' || kind === 'moved') this.log.push(event);
    this.events.push(event);
  }
  /** The user leaves the row, or the field goes (`isOpen`). */
  see(isOpen?: boolean) {
    if (this.row && this.text.trim()) mockSeen.push({ lines: this.lines, id: this.row.id, title: this.text, isOpen });
  }
  private goTo(place: Place, row: Row | null) {
    this.place = place;
    this.row = row;
    this.arrived = this.text;
    this.isStuck = false;
  }

  private name(place: Place, uid: string, title: string, around: [RowAbove[], RowAbove[], RowAbove[]], isKept: boolean, stored: string): string | undefined {
    const isNew = place.move !== this.named.move || place.line !== this.named.line;
    const isMove = place.move > this.place.move;
    if (isMove && this.place.move >= 0) {
      this.see();
      this.tell('moved');
    } else if (this.place.move < 0) {
      // A new field goes on where the last one was.
      const last = mockSeen.at(-1);
      if (last?.isOpen && mockUidOf(last) === uid) mockSeen.pop();
    }
    this.named = place;
    this.log = this.log.filter(e => e.move === place.move ? e.line >= place.line : e.move === place.move - 1);
    if (!isMove && place.line !== this.place.line) return undefined;
    const before = this.text;
    let row = this.row;
    if (isMove || !row || (row.id !== uid && !row.id.startsWith('+'))) {
      row = { id: uid, title, saved: stored, isKept, isNextHere: true, staysHere: true, above: [] };
      this.goTo(place, row);
    } else if (isNew) {
      // Right after Return, what is typed belongs behind the title. Any other row has its whole title here.
      if (row.id === `+${place.move}.${place.line}`) row.title = title + row.title;
      else if (row.title === this.arrived) row.title = title;
      row.id = uid;
      row.saved = stored;
      this.arrived = title;
    }
    row.isKept = isKept;
    const known = new Map<string, Row>([[uid, row]]);
    const rowsOf = (list: RowAbove[]) => list.map(({ uid: id, title: saved, isNextHere, staysHere, isKept: isParent }) => {
      if (id === null) return null;
      if (!known.has(id)) known.set(id, { id, title: saved, saved, isKept: isParent, isNextHere, staysHere, above: [] });
      return known.get(id)!;
    });
    [row.above, row.next, row.kept] = around.map(rowsOf);
    return isMove || this.text !== before ? this.held : undefined;
  }
  private edited(raw: string): string | undefined {
    const typed = raw.replaceAll(ZWSP, '');
    if (!this.row) return raw === ZWSP ? undefined : this.held;
    const broken = brokenText(this.text, typed);
    if (broken) {
      const lines = broken.lines.length > 1 ? broken.lines : [broken.joined, ''];
      for (const line of lines.slice(0, -1)) {
        if (this.row) this.row.title = line;
        this.go();
      }
      if (broken.lines.length > 1) {
        this.row!.title = lines.at(-1)!;
        this.tell('text');
      }
      return this.held;
    }
    if (raw === '' && this.text === '') return this.backspace(this.row);
    if (typed !== this.text) {
      this.row.title = typed;
      this.tell('text');
    }
    return raw === '' ? this.held : undefined;
  }
  private backspace(from: Row): string {
    if (!from.saved.trim()) return this.up(from);
    if (this.isHeld || from.isKept) return this.held;
    if (!this.props.asks) return this.up(from);
    this.asked++;
    this.tell('ask');
    return this.held;
  }
  private up(from: Row): string {
    const to = from.above.at(-1);
    if (to === null && !this.isAnswered) {
      this.ignored++;
      this.isStuck = true;
      return this.held;
    }
    this.tell('up', to?.id);
    if (from.saved.trim()) mockSeen.push({ lines: this.lines, id: from.id, title: '', isDeleted: true });
    from.title = from.saved;
    if (to) {
      to.above = from.above.slice(0, -1);
      to.next ??= to.isNextHere ? [...to.above, to] : [null];
      to.kept ??= to.staysHere ? [...to.above, to] : [null];
    }
    this.goTo({ ...this.place, line: this.place.line + 1 }, to ?? null);
    return this.held;
  }
  private go(): string {
    const from = this.row;
    if (!from) return this.held;
    if (this.isStuck && !from.title.trim()) {
      this.isStuck = false;
      from.title = from.saved;
      if (!from.title.trim()) return this.held;
    }
    this.see();
    this.tell('return');
    const { move, line } = this.place;
    let row: Row | null = null;
    if (from.title.trim()) {
      from.saved = from.title;
      if (from.kept!.at(-1) === from) from.above = from.kept!.slice(0, -1);
      for (const above of from.above) if (above) above.next = above.kept = undefined;
      row = { id: `+${move}.${line + 1}`, title: '', saved: '', isKept: false, isNextHere: true, staysHere: true, above: from.next! };
      row.next = row.kept = [...from.kept!, row];
    }
    this.goTo({ move, line: line + 1 }, row);
    return this.held;
  }

  /** Runs one call, writes its answer into the field and publishes, as TitleFieldView does. */
  private call(what: (string | number)[], run: () => string | undefined) {
    const known = this.events.length;
    const text = run();
    if (text !== undefined) this.holds = text;
    this.props.typed!.value = [...this.log, this.event(this.n, 'text')];
    const name = (id: string | null) => id === null ? '-' : nameOf(id);
    this.trace.push(what.join('\t'), ['=', this.holds.replace(ZWSP, '.'), this.shown ?? '-'].join('\t'),
      ...this.events.slice(known).map(e => ['>', e.n, e.move, e.line, e.kind, name(e.row), e.text, name(e.to)].join('\t')));
  }
  send(props: TitleFieldProps, lags: boolean) {
    this.waiting = props;
    if (!lags || !this.isMounted) this.arrive();
    this.isMounted = true;
  }
  arrive() {
    const props = this.waiting;
    this.waiting = undefined;
    if (props) this.update(props);
  }
  update(props: TitleFieldProps) {
    this.props = props;
    const { move, line, uid, title, above, next, kept, isKept, stored } = props;
    const written = [above, next, kept].map(list =>
      list.map(r => r.uid === null ? '?' : `${nameOf(r.uid)}~${r.title}~${+r.isNextHere}${+r.staysHere}${+r.isKept}`).join(';'));
    this.call(['name', move, line, nameOf(uid), title, ...written, +isKept, stored], () => this.name({ move, line }, uid, title, [above, next, kept], isKept, stored));
  }
  key(key: string) {
    this.isHeld = key === '_' && this.wasBackspace;
    this.wasBackspace = key === '<' || key === '_';
    if (key === '|') return this.call(['go'], () => this.go());
    // "~": the keyboard corrects the last word.
    const raw = this.wasBackspace ? backspace(this.holds) : key === '~' ? this.holds.replace(/[^\s\u200B]+$/, 'fix') : this.holds + (PASTES[key] ?? key);
    this.call([key === '_' ? 'held' : 'raw', raw.replace(ZWSP, '.').replaceAll('\r', '\\r').replaceAll('\n', '\\n')], () => {
      this.holds = raw;
      return this.edited(raw);
    });
  }
  /** JavaScript changed the title of this row. Ignored once the field is on another one. */
  setTitle(move: number, line: number, title: string) {
    this.call(['write', move, line, title], () => {
      if (move !== this.place.move || line !== this.place.line) return undefined;
      if (this.row) this.row.title = title;
      return this.held;
    });
  }
  focus() { this.call(['focus'], () => { this.tell('focus'); return undefined; }); }
}

let mockField: NativeField | undefined;
let mockTrace: string[] = [];
/** The props JavaScript renders reach the field only with a later key. */
let mockLags = false;
const mockCreate = () => new NativeField(mockTrace);
jest.mock('../../../../modules/forgor-compose', () => {
  const React = jest.requireActual('react');
  function TitleField({ ref, ...props }: TitleFieldProps) {
    const [field] = React.useState(() => mockCreate());
    React.useImperativeHandle(ref, () => ({ blur: async () => {}, setTitle: async (move: number, line: number, title: string) => field.setTitle(move, line, title) }), [field]);
    React.useLayoutEffect(() => {
      field.send(props, mockLags);
    });
    React.useLayoutEffect(() => {
      mockField = field;
      field.focus();
      return () => {
        field.see(true);
        if (mockField === field) mockField = undefined;
      };
    }, [field]);
    return null;
  }
  return { ...jest.requireActual('../../../../modules/forgor-compose/__mocks__/index.ts'), TitleField };
});
jest.mock('@expo/ui/jetpack-compose', () => {
  const React = jest.requireActual('react');
  return {
    SuggestionChip: Object.assign(() => null, { Label: () => null }),
    Text: 'Text',
    useNativeState: (initial: unknown) => React.useState(() => ({ value: initial }))[0],
  };
});

/** Random runs per screen, each typed at four speeds. */
const RUNS = Number(process.env.TITLE_RUNS ?? 50);

const SHORT = [['P', 'Parent'], ['S', 'Sub', 'P'], ['B', 'Beta'], ['C', 'Gamma']];

/** Each row: uid, title, uid of the parent, the list it is in ("Test" or another) and its due date. */
async function openList(rows: string[][]) {
  const workspace = new Workspace({ records: new MemorySyncStore(), meta: new LocalMeta(new MemoryKeyValueStore()) });
  await workspace.start();
  const lists = new Map<string, string>();
  const ids = new Map<string, string>();
  workspace.store.transact(tx => {
    rows.forEach(([uid, title, parentUid, name = 'Test', due], i) => {
      if (!lists.has(name)) lists.set(name, createList(tx, { name, color: '#007AFF' }));
      const id = tx.newId();
      ids.set(uid, id);
      const task = { completed: false, tags: [], sortOrder: (i + 1) * 1024, uid, title, ...(parentUid && { parentUid }), ...(due && { due }) };
      tx.put('tasks', id, { id, listId: lists.get(name)!, task });
    });
  });
  const sources = [...lists.values()].map(id => workspace.listSession(id));
  // Until the list that a tap has left hears of it, two are being edited. The field is in the one that was last.
  const newest = { current: sources[0] };
  for (const source of sources) {
    let before: string | undefined;
    source.subscribe(() => {
      const { editingUid } = source.getSnapshot().ui;
      if (editingUid && editingUid !== before) newest.current = source;
      before = editingUid;
    });
  }
  const removed = new Set<string>();
  return {
    source: sources[0],
    sources,
    newest,
    account: accountSourceOf(workspace),
    removed,
    /** As a sync does it. */
    remove(uid: string) {
      removed.add(uid);
      workspace.store.transact(tx => tx.remove('tasks', ids.get(uid)!));
    },
  };
}
type Opened = Awaited<ReturnType<typeof openList>>;
type Source = Opened['source'];

/** The same for a board, with the third of each row its column. What the screens ask a list, it asks the board. */
async function openBoard(rows: string[][]): Promise<Opened> {
  const workspace = new Workspace({ records: new MemorySyncStore(), meta: new LocalMeta(new MemoryKeyValueStore()) });
  await workspace.start();
  const boardId = workspace.store.transact(tx => {
    const id = createBoard(tx, { title: 'Board', color: '#007AFF' });
    [...new Set(rows.map(row => row[2]))].forEach((title, order) => tx.put('columns', title, { id: title, boardId: id, title, order }));
    rows.forEach(([uid, title, columnId], order) => tx.put('cards', uid, {
      id: uid, boardId: id, columnId, title, order, description: '', due: null, done: null, archived: false, labelIds: [], createdAt: '',
    }));
    return id;
  });
  const board = workspace.boardSession(boardId);
  const removed = new Set<string>();
  const source = { board, getSnapshot: () => ({ ...mockBoard.getSnapshot(), notice: board.getSnapshot().notice }) } as unknown as Source;
  return {
    source, sources: [source], newest: { current: source }, account: accountSourceOf(workspace), removed,
    remove(uid) {
      removed.add(uid);
      workspace.store.transact(tx => tx.remove('cards', uid));
    },
  };
}

const none: ReadonlySet<string> = new Set();
type Hands = { tap(uid: string): void; add(): void; drafts(): string[] };
type ScreenProps = { source: Source; newest: { current: Source }; account: AccountSource; hands: { current: Hands } };

/** The parts of a list screen that take part in typing. */
function List({ source, hands }: ScreenProps) {
  const state = useSyncExternalStore(source.subscribe, source.getSnapshot).ui;
  const latest: LatestList = useRef({ state, rows: [] as VisibleRow[] });
  const { drafts, retiringUid, retiring, editing } = useKeyboardHandoff(source, latest);
  const { rows, shown } = useListRows({ state, retiring, retiringUid, lingering: none, sort: 'manual', ready: true });
  useLayoutEffect(() => { latest.current = { state, rows }; }, [state, rows, latest]);
  const actions = useRowActions({ controller: source, latest, editing, drafts, linger: () => {}, readOnly: false, accent: '' });
  useImperativeHandle(hands, () => ({
    tap: uid => { if (rows.some(r => r.uid === uid)) actions.startEditing(uid); },
    add: () => { editing.handOffToNewRow(); source.dispatch({ type: 'addAtEnd' }); },
    drafts: () => [...drafts.keys()],
  }), [actions, drafts, editing, rows, source]);
  const { editingUid } = state;
  const around = useMemo(() => rowsAround(rows, state, 'subtasks'), [rows, state]);
  return (
    <ReorderableList data={shown} keyExtractor={r => r.uid} estimatedItemSize={56} editing={editingUid}
      renderItem={({ uid, task }) => uid !== editingUid ? <></> : (
        <EditableTitle uid={uid} initialTitle={drafts.get(uid) ?? task.title} around={around} drafts={drafts}
          blocked={actions.blocked} registerField={actions.registerField} onSubmitTitle={actions.submitTitle}
          onBlurTitle={actions.blurTitle} onFocusTitle={actions.focusTitle} onBackspaceEmpty={actions.backspaceEmpty} />
      )} />
  );
}

const NOW = new Date(2026, 11, 29, 12);
const TODAY = localDayOf(NOW);

/** The same of a smart list. In "All" a new row is right below, above the subtasks, until it is left. The others are flat. */
function Smart({ account, newest, hands, route }: ScreenProps & { route: 'smart:All' | 'smart:Today' | 'smart:Scheduled' }) {
  const lists = useSyncExternalStore(account.subscribe, account.lists);
  const tasks = useSyncExternalStore(account.subscribe, account.tasks);
  const tree = (lingering?: ReadonlySet<string>) => sectionsFor(route, { tasks, dueItems: [], lists }, NOW, false, undefined, [], lingering);
  const isFlat = route !== 'smart:All';
  const results = useSmartRows(account, isFlat ? tree() : { tree });
  const { listId } = newest.current;
  const { ui } = newest.current.getSnapshot();
  const items = results.groups.flatMap(group => group.items.flatMap(item => item.kind === 'task' ? [{ item, group }] : []));
  const editing = items.find(({ item }) => item.listId === listId && item.task.uid === ui.editingUid)?.item.key;
  useImperativeHandle(hands, () => ({
    tap: uid => {
      const found = items.find(i => i.item.task.uid === uid);
      if (found) results.props(found.item, found.group)!.actions.startEditing(uid);
    },
    add: () => results.add(lists[0].id, isFlat ? { id: 'allDay', day: TODAY, items: [] } : results.groups[0]),
    drafts: () => [...new Set(items.flatMap(({ item, group }) => [...results.props(item, group)?.actions.drafts.keys() ?? []]))],
  }));
  const around = rowsAround(results.rows.get(listId) ?? [], ui, isFlat ? 'flat' : 'row');
  return (
    <>
      {results.bindings}
      <ReorderableList data={items} keyExtractor={i => i.item.key} estimatedItemSize={56} editing={editing}
        renderItem={({ item, group }) => {
          const { uid, title } = item.task;
          const actions = item.key === editing && results.props(item, group)?.actions;
          return !actions ? <></> : (
            <EditableTitle uid={uid} initialTitle={actions.drafts.get(uid) ?? title} around={around} drafts={actions.drafts}
              blocked={actions.blocked} registerField={actions.registerField} onSubmitTitle={actions.submitTitle}
              onBlurTitle={actions.blurTitle} onFocusTitle={actions.focusTitle} onBackspaceEmpty={actions.backspaceEmpty} />
          );
        }} />
    </>
  );
}
const All = (props: ScreenProps) => <Smart {...props} route="smart:All" />;
const Today = (props: ScreenProps) => <Smart {...props} route="smart:Today" />;
const Scheduled = (props: ScreenProps) => <Smart {...props} route="smart:Scheduled" />;

/** The parts of the board screen that take part in typing. */
function Board({ source, hands }: ScreenProps) {
  const session = (source as unknown as { board: BoardSession }).board;
  const { columns } = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const entry = useCardEntry(session, { accent: '', labels: [], onDelete: () => {} });
  const rows = columns.flatMap(entry.rows);
  useImperativeHandle(hands, () => ({
    tap: uid => { const row = rows.find(r => r.key === uid); if (row?.card) entry.edit(row.card); },
    // Without the title of a deleted card, which the button would offer.
    add: () => { session.clearRecoveredTitle(); entry.start(columns[0].id); },
    drafts: () => [...entry.drafts.keys()],
  }));
  const editing = entry.active?.key;
  return (
    <ReorderableList data={rows} keyExtractor={r => r.key} estimatedItemSize={56} editing={editing}
      renderItem={row => row.key !== editing ? <></> : (
        <CardTitle row={row} columnTitle="" editing={{ drafts: entry.drafts, field: entry.field, title: entry.titleOf(row.key), around: entry.around() }} />
      )} />
  );
}

type Random = (below: number) => number;
/** JavaScript answers every key at once, none before the last one, or now and then some of them. */
type Speed = 'instant' | 'stalled' | Random;
interface Options {
  rows?: string[][];
  Screen?: (props: ScreenProps) => ReactNode;
  /** What JavaScript renders reaches the field later. */
  lags?: boolean;
}

/** The Backspaces of the last run into a row the field didn't know. */
let ignored = 0;
/** How often it asked whether to delete a card. What is typed then counts only if it comes before the question. */
let asked = 0;
/** Where the last run stored something else than the field had shown. */
let unlike = '';
/** The drafts and pins that it left for deleted reminders, and the notices. */
let leftovers: string[] = [];
/** The lists that were still being edited. */
let edited = 0;

/**
 * Types `keys` and gives the stored titles, a subtask's with a ">". A capital taps that row, `|` is Return,
 * `<` Backspace, `_` the same a moment later, as of a held key, `~` a correction by the keyboard, `+` the add button, and see `PASTES`. A last `!` leaves the screen, a last
 * `#` the app, before JavaScript hears of the keys it doesn't know yet. `-B` deletes that row, as a sync does,
 * and `,` lets JavaScript hear of the keys so far, and its answer reach the field only at a `;`.
 */
async function type(keys: string, speed: Speed, { rows = SHORT, Screen = List, lags = false }: Options = {}) {
  mockNames = new Map();
  mockLags = false;
  mockSeen = [];
  mockPins = [];
  ignored = 0;
  asked = 0;
  const { sources, removed, remove, ...screen } = await (Screen === Board ? openBoard : openList)(rows);
  const hands = { current: {} as Hands };
  let background = () => {};
  const listen = jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    background = () => listener('background');
    return { remove() {} } as ReturnType<typeof AppState.addEventListener>;
  });
  const root = createRoot();
  await act(async () => root.render(<Screen {...screen} hands={hands} />));

  // React Native hands over what has queued up in one task, in order.
  const queue: (() => void)[] = [];
  const collect = () => {
    if (!mockField) return;
    const { onTitle } = mockField.props;
    for (const event of mockField.events.splice(0)) queue.push(() => onTitle(event));
  };
  const deliver = (count = Infinity) => {
    collect();
    const events = queue.splice(0, count);
    return act(async () => events.forEach(event => event()));
  };
  const settle = async () => {
    do {
      await deliver();
      mockField?.arrive();
    } while (mockField?.events.length);
  };
  let isTapped = false;
  const typed = characters(keys);
  for (let i = 0; i < typed.length; i++) {
    const key = typed[i];
    mockLags = lags;
    if (key === '!' || key === '#') {
      await act(async () => {
        queue.splice(0).forEach(event => event());
        if (key === '#') background();
        else root.render(<></>);
      });
    } else if (key === '-') {
      const uid = typed[++i];
      // Before the keys of the stall, which JavaScript hears of later.
      await act(async () => remove(uid));
      continue;
    } else if (key === ',') {
      mockLags = true;
      isTapped = false;
      await deliver();
      continue;
    } else if (key === ';') {
      mockField?.arrive();
      continue;
    } else if (/^[A-Z+]$/.test(key)) {
      collect();
      queue.push(() => key === '+' ? hands.current.add() : hands.current.tap(key));
      isTapped = true;
      if (speed === 'instant') await settle();
      continue;
    }
    // The field can't know of a tap elsewhere, so the user waits for that one to be answered.
    if (isTapped) await settle();
    isTapped = false;
    if (mockField && !/[!#]/.test(key)) {
      mockField.key(key);
      ignored += mockField.ignored;
      mockField.ignored = 0;
      asked += mockField.asked;
      mockField.asked = 0;
      if (speed === 'instant') await settle();
      else if (speed !== 'stalled') {
        if (speed(3) === 0) await deliver(1 + speed(4));
        else if (speed(3) === 0) mockField?.arrive();
      }
    }
  }
  mockLags = false;
  if (!/[!#]$/.test(keys)) await settle();
  const isStored = (uid: string) => sources.some(s => uid in s.getSnapshot().ui.tasks);
  // None if the screen has been left.
  leftovers = !hands.current ? [] : [
    ...hands.current.drafts().filter(uid => !isStored(uid)).map(uid => 'draft ' + nameOf(uid)),
    ...mockPins.filter(p => !isStored(p.item.task.uid)).map(p => 'pin ' + nameOf(p.item.task.uid)),
    ...sources.flatMap(s => s.getSnapshot().notice ?? []),
  ];
  edited = sources.filter(s => s.getSnapshot().ui.editingUid).length;
  await act(async () => root.unmount());
  listen.mockRestore();
  const tasks = sources.flatMap(s => Object.values(s.getSnapshot().ui.tasks));

  const expected = new Map(rows.map(([uid, title]) => [uid, title]));
  for (const seen of mockSeen) {
    if (seen.isDeleted) expected.delete(mockUidOf(seen));
    else expected.set(mockUidOf(seen), seen.title);
  }
  for (const uid of removed) expected.delete(uid);
  const list = (titles: Iterable<[string, string]>) => [...titles].map(([uid, title]) => `${nameOf(uid)}: ${title}`).sort().join(', ');
  const [shown, stored] = [list(expected), list(tasks.map(t => [t.uid, t.title]))];
  unlike = shown === stored ? '' : `shown ${shown}\n  stored  ${stored}`;
  return tasks.map(t => (t.parentUid ? '>' : '') + t.title).sort().join(', ');
}

const others = (...titles: string[]) => titles.sort().join(', ');
const FIXED: [what: string, keys: string, stored: string][] = [
  ['a new row', 'P|x', others('Parent', '>Sub', 'Beta', 'Gamma', 'x')],
  ['words with their Returns', 'Bz|egg|ham', others('Parent', '>Sub', 'Betaz', 'Gamma', 'egg', 'ham')],
  // The new row is below the subtasks, so Backspace goes to the last of them, not to the parent.
  ['back into a subtask', 'P|<', others('Parent', '>Sub', 'Beta', 'Gamma')],
  ['back into a subtask, and a letter', 'P|<x', others('Parent', '>Subx', 'Beta', 'Gamma')],
  ['back into a subtask and one letter off', 'P|<<', others('Parent', '>Su', 'Beta', 'Gamma')],
  ['two letters off', 'P|<<<', others('Parent', '>S', 'Beta', 'Gamma')],
  ['one letter off and another on', 'P|<<x', others('Parent', '>Sux', 'Beta', 'Gamma')],
  ['the letter that was there in the guess', 'P|<<t', others('Parent', '>Sut', 'Beta', 'Gamma')],
  ['through the subtask, which goes, into the parent', 'P|<<<<<<y', others('Pareny', 'Beta', 'Gamma')],
  ['back into a subtask, then a Return', 'P|<<|m', others('Parent', '>Su', '>m', 'Beta', 'Gamma')],
  // The blank row that the tap has left stays for a moment, but Backspace doesn't lead there.
  ['past a blank row that a tap has left', 'P|B<<<<<x', others('Parent', '>Subx', 'Gamma')],
  ['back through a new row, which goes', 'B|x|<<<y', others('Parent', '>Sub', 'Betay', 'Gamma')],
  ['two emptied reminders', 'C<<<<<<<<<<<x', others('Parent', '>Subx')],
  ['the first reminder', 'P<<<<<<<x', others('Parent', '>Sub', 'Beta', 'Gamma').replace('Parent', 'x')],
  ['an emptied reminder that is left', 'B<<<<C', others('Parent', '>Sub', 'Beta', 'Gamma')],
  ['typing in an emptied one', 'B<<<<x', others('Parent', '>Sub', 'x', 'Gamma')],
  ['a held Backspace', 'C<__________', others('Parent', '>Sub', 'Beta', 'Gamma')],
  ['a held Backspace, and another', 'C<_____<x', others('Parent', '>Sub', 'Betax')],
  ['a held Backspace from a new row', 'C|<__________<x', others('Parent', '>Sub', 'Betax')],
  ['a letter deleted in the row above', 'C|<<', others('Parent', '>Sub', 'Beta', 'Gamm')],
  ['down, up and down again', 'Bq|<<<|m', others('Parent', '>Sub', 'Bet', 'Gamma', 'm')],
  // A tap is no answer to a Return.
  ['a tap after a letter', 'B|xC', others('Parent', '>Sub', 'Beta', 'Gamma', 'x')],
  ['a tap after two words', 'Bz|egg|hamC', others('Parent', '>Sub', 'Betaz', 'Gamma', 'egg', 'ham')],
  ['a tap after going back', 'P|<<yC', others('Parent', '>Suy', 'Beta', 'Gamma')],
  ['a tap on the row Return was pressed in', 'B|xB', others('Parent', '>Sub', 'Beta', 'Gamma', 'x')],
  ['typing after the tap', 'B|xCy', others('Parent', '>Sub', 'Beta', 'Gammay', 'x')],
  ['a tap and nothing else', 'BqC', others('Parent', '>Sub', 'Betaq', 'Gamma')],
  ['the add button', 'B|x+', others('Parent', '>Sub', 'Beta', 'Gamma', 'x')],
  // Return in a blank row ends editing, so there is no row for these letters.
  ['letters after the end', 'B||xS', others('Parent', '>Sub', 'Beta', 'Gamma')],
  ['letters after the end, no tap', 'B||x', others('Parent', '>Sub', 'Beta', 'Gamma')],
  // Leaving before JavaScript has heard of a thing.
  ['leaving the screen', 'Bz|egg|ham!', others('Parent', '>Sub', 'Betaz', 'Gamma', 'egg', 'ham')],
  ['leaving the app', 'Bz|egg|ham#', others('Parent', '>Sub', 'Betaz', 'Gamma', 'egg', 'ham')],
  ['leaving the app in a title', 'Bz#', others('Parent', '>Sub', 'Betaz', 'Gamma')],
  ['leaving after a guess', 'P|<<y!', others('Parent', '>Suy', 'Beta', 'Gamma')],
  ['leaving right after the tap', 'B|xB!', others('Parent', '>Sub', 'Beta', 'Gamma', 'x')],
];

/** Titles whose last character is more than one unit, and "All", where the row above a new one is the parent. */
const PAY = [['P', 'Pay \u{1F389}'], ['S', 'Renew', 'P'], ['B', 'Beta']];
const FLAG = [['P', 'Pay \u{1F1E9}\u{1F1EA}'], ['S', 'Bag', 'P'], ['B', 'Beta']];
const FAMILY = [['P', 'Trip \u{1F468}\u200D\u{1F469}\u200D\u{1F467}'], ['S', 'Pack', 'P'], ['B', 'Beta']];
const EMOJI_SUB = [['P', 'Plain'], ['S', 'Renew \u{1F389}', 'P'], ['B', 'Cafe\u0301']];
const MORE: [what: string, keys: string, stored: string, options: Options][] = [
  ['a parent that ends in an emoji', 'P|<<z', 'Beta, Pay \u{1F389}, >Renez', { rows: PAY }],
  ['in a flag', 'P|<<z', 'Beta, >Baz, Pay \u{1F1E9}\u{1F1EA}', { rows: FLAG }],
  ['in a family', 'P|<<z', 'Beta, >Pacz, Trip \u{1F468}\u200D\u{1F469}\u200D\u{1F467}', { rows: FAMILY }],
  ['a subtask that ends in an emoji', 'P|<<z', 'Cafe\u0301, Plain, >Renew z', { rows: EMOJI_SUB }],
  ['an accent of its own', 'B|<<z', 'Cafez, Plain, >Renew \u{1F389}', { rows: EMOJI_SUB }],
  ['an emoji typed and deleted', 'B\u{1F389}|\u{1F1E9}\u{1F1EA}x<<<<y', 'Betay, Pay \u{1F389}, >Renew', { rows: PAY }],
  ['a correction in the subtask', 'P|<~', others('Parent', '>fix', 'Beta', 'Gamma'), {}],
  ['a correction in a new row', 'B|teh~|x', others('Parent', '>Sub', 'Beta', 'Gamma', 'fix', 'x'), {}],
  ['All: back into the parent', 'P|<<', others('Paren', '>Sub', 'Beta', 'Gamma'), { Screen: All }],
  ['All: and a letter', 'P|<<x', others('Parenx', '>Sub', 'Beta', 'Gamma'), { Screen: All }],
  ['All: down, up and down again', 'P|<x|y', others('Parentx', '>Sub', 'Beta', 'Gamma', 'y'), { Screen: All }],
  // Once it is left, the new row is below the subtasks here, too.
  ['All: back through a new row', 'P|x|<<<y', others('Parent', '>Suby', 'Beta', 'Gamma'), { Screen: All }],
  ['All: back through one without subtasks above', 'B|x|<<<y', others('Parent', '>Sub', 'Betay', 'Gamma'), { Screen: All }],
  ['All: a tap after a letter', 'P|xC', others('Parent', '>Sub', 'Beta', 'Gamma', 'x'), { Screen: All }],
  ['All: emoji', 'P|<<z', 'Beta, Pay z, >Renew', { Screen: All, rows: PAY }],
];
/** In a flat list nobody knows yet what is above a row that has been left. So the last Backspace here does nothing. */
const FLAT = [['A', 'aa', '', 'Test', TODAY], ['B', 'bb', '', 'Test', TODAY], ['C', 'cc', '', 'Test', TODAY]];
const REFUSED: [what: string, keys: string, stored: string, onTime?: string][] = [
  // On time Backspace deletes it, and here it did nothing, so the title comes back with the Return.
  ['a Return on the emptied title of a new row', 'B|milk|<<<<<<|egg|ham', 'aa, bb, cc, egg, ham, milk', 'aa, bb, cc, egg, ham'],
  ['a Return on the emptied title of an old row', 'C|<<<<|egg|ham', 'aa, bb, cc, egg, ham', 'aa, bb, egg, ham'],
  ['a Return in a new row', 'C<<<q|<|egg|ham', 'aa, bbq, egg, ham'],
  ['a Return on what was typed and deleted again after it', 'B|milk|<<<<<<x<|egg', 'aa, bb, cc, egg, milk', 'aa, bb, cc, egg'],
];
/** Two columns. Backspace doesn't lead out of one, and in its first card ends editing. */
const COLUMNS = [['P', 'Parent', 'x'], ['S', 'Sub', 'x'], ['B', 'Beta', 'y'], ['C', 'Gamma', 'y']];
const CARDS: [what: string, keys: string, stored: string][] = [
  ['a new card', 'P|x', others('Parent', 'Sub', 'Beta', 'Gamma', 'x')],
  ['words with their Returns', 'Bz|egg|ham', others('Parent', 'Sub', 'Betaz', 'Gamma', 'egg', 'ham')],
  ['back into the card above', 'P|<x', others('Parentx', 'Sub', 'Beta', 'Gamma')],
  ['into a new card and on', 'B|x|<y|z', others('Parent', 'Sub', 'Beta', 'Gamma', 'xy', 'z')],
  ['a held Backspace asks nothing', 'B<<<___', others('Parent', 'Sub', 'Beta', 'Gamma')],
  ['a tap in another column', 'P|xBy', others('Parent', 'Sub', 'Betay', 'Gamma', 'x')],
  ['the add button', 'B|x+y|z', others('Parent', 'Sub', 'Beta', 'Gamma', 'x', 'y', 'z')],
  ['Return in a blank card, and the add button', 'B||+y', others('Parent', 'Sub', 'Beta', 'Gamma', 'y')],
  ['leaving the screen', 'Bz|egg|ham!', others('Parent', 'Sub', 'Betaz', 'Gamma', 'egg', 'ham')],
  ['leaving the app', 'Bz|egg|ham#', others('Parent', 'Sub', 'Betaz', 'Gamma', 'egg', 'ham')],
];
/** Several lines at once: the same as those lines typed. */
const PASTED: [what: string, keys: string, stored: string, options?: Options][] = [
  ['behind a title', 'P2', others('Parentk', '>Sub', 'Beta', 'Gamma', 'l')],
  ['in a subtask', 'S2', others('Parent', '>Subk', '>l', 'Beta', 'Gamma')],
  ['in a new row, and on', 'B|2x|y', others('Parent', '>Sub', 'Beta', 'Gamma', 'k', 'lx', 'y')],
  ['with blank lines', 'B3', others('Parent', '>Sub', 'Beta', 'Gamma', 'm', 'n', 'o')],
  ['into a blank row', 'B|3', others('Parent', '>Sub', 'Beta', 'Gamma', 'm', 'n', 'o')],
  ['into a blank row where the keyboard corrects nothing', 'B1~3', others('Parent', '>Sub', 'Betaw', 'Gamma', 'm', 'n', 'o')],
  ['into a row that Backspace has emptied', 'B|x<3', others('Parent', '>Sub', 'Beta', 'Gamma', 'm', 'n', 'o')],
  ['into the row above, after Backspace', 'B1<3', others('Parent', '>Sub', 'Bet' + 'aw', 'Gamma', 'm', 'n', 'o')],
  ['two in a row', 'C32', others('Parent', '>Sub', 'Beta', 'Gamma', 'm', 'n', 'ok', 'l')],
  ['a word with its Return', 'B12', others('Parent', '>Sub', 'Betaw', 'Gamma', 'k', 'l')],
  ['back up through them', 'B3<<<<x', others('Parent', '>Sub', 'Beta', 'Gamma', 'mx')],
  ['a tap right after', 'B3Cy', others('Parent', '>Sub', 'Beta', 'Gammay', 'm', 'n', 'o')],
  ['leaving the screen', 'P3!', others('Parent', '>Sub', 'Beta', 'Gamma', 'm', 'n', 'o')],
  ['leaving the app', 'P3#', others('Parent', '>Sub', 'Beta', 'Gamma', 'm', 'n', 'o')],
  ['All: behind a parent', 'P3', others('Parent', '>Sub', 'Beta', 'Gamma', 'm', 'n', 'o'), { Screen: All }],
];
const optionsOf = ({ Screen, rows }: Options) => `${Screen ? Screen.name + ' ' : ''}${rows ? rows[0][1] + ' ' : ''}`;

beforeEach(() => { mockTrace = []; });

describe('stores the same however late JavaScript is', () => {
  test.each(FIXED)('%s: %s', async (_what, keys, stored) => {
    expect(await type(keys, 'instant')).toBe(stored);
    expect(await type(keys, 'stalled')).toBe(stored);
    expect(unlike).toBe('');
    expect(ignored).toBe(0);
  });

  test.each(MORE)('%s: %s', async (_what, keys, stored, options) => {
    const sorted = stored.split(', ').sort().join(', ');
    expect(await type(keys, 'instant', options)).toBe(sorted);
    expect(await type(keys, 'stalled', options)).toBe(sorted);
    expect(unlike).toBe('');
    expect(ignored).toBe(0);
  });

  test.each(PASTED)('pasted lines, %s: %s', async (...[, keys, stored, options]: (typeof PASTED)[0]) => {
    expect(await type(asTyped(keys), 'instant', options)).toBe(stored);
    expect(await type(keys, 'instant', options)).toBe(stored);
    expect(await type(keys, 'stalled', options)).toBe(stored);
    expect(unlike).toBe('');
    expect(leftovers).toEqual([]);
  });

  test.each([
    ['P3', others('Parent', 'Sub', 'Beta', 'Gamma', 'm', 'n', 'o')],
    ['P|2x', others('Parent', 'Sub', 'Beta', 'Gamma', 'k', 'lx')],
    ['P3!', others('Parent', 'Sub', 'Beta', 'Gamma', 'm', 'n', 'o')],
  ])('pasted lines on a board: %s', async (keys, stored) => {
    for (const speed of ['instant', 'stalled'] as const) expect(await type(keys, speed, { Screen: Board, rows: COLUMNS })).toBe(stored);
    expect(unlike).toBe('');
  });

  test.each(CARDS)('on a board, %s: %s', async (_what, keys, stored) => {
    const options = { Screen: Board, rows: COLUMNS };
    expect(await type(keys, 'instant', options)).toBe(stored);
    expect(await type(keys, 'stalled', options)).toBe(stored);
    expect(unlike).toBe('');
    expect(ignored).toBe(0);
    expect(leftovers).toEqual([]);
  });

  for (const Screen of [Today, Scheduled]) {
    test.each(REFUSED)(`${Screen.name}, after a Backspace that did nothing, %s: %s`, async (_what, keys, stored, onTime = stored) => {
      const options = { Screen, rows: FLAT };
      expect(await type(keys, 'instant', options)).toBe(onTime);
      expect(await type(keys, 'stalled', options)).toBe(stored);
      expect(ignored).toBeGreaterThan(0);
      expect(unlike).toBe('');
      const different: string[] = [];
      for (let from = 0; from <= keys.length; from++) {
        for (let to = from; to <= keys.length; to++) {
          const late = keys.slice(0, from) + ',' + keys.slice(from, to) + ';' + keys.slice(to);
          const got = await type(late, 'stalled', options);
          if (![stored, onTime].includes(got) || unlike) different.push(`${late}: ${got} ${unlike}`);
        }
      }
      expect(different).toEqual([]);
    });
  }

  const RANDOM = [
    ['P', 'Parent'], ['S', 'Sub one \u{1F389}', 'P'], ['T', 'Two', 'P'], ['B', 'Beta \u{1F468}\u200D\u{1F469}\u200D\u{1F467}'], ['C', 'Gamma \u{1F1E9}\u{1F1EA}'],
  ];
  // Soon empty, so Backspace goes on into the rows above.
  const TINY = [['P', 'a'], ['S', '\u{1F389}', 'P'], ['T', 'bc', 'P'], ['B', 'd'], ['C', '\u{1F1E9}\u{1F1EA}']];
  const DUE = TINY.map(([uid, title, parent = '']) => [uid, title, parent, 'Test', TODAY]);
  // A new row made in "Overdue" is due today, so it leaves that section with the edit.
  const OVERDUE = DUE.map(row => row[0] === 'T' ? [...row.slice(0, 4), '2026-12-01'] : row);
  const TWO_LISTS = DUE.map(([uid, title, parent, , due]) => [uid, title, parent, 'PST'.includes(uid) ? 'Test' : 'Other', due]);
  const BOARD = TINY.map(([uid, title]) => [uid, title, 'PST'.includes(uid) ? 'x' : 'y']);
  const SCREENS: [string, Options][] = [
    ['a list', { rows: RANDOM }], ['All', { Screen: All, rows: RANDOM }],
    ['a list of short titles', { rows: TINY }], ['All with short titles', { Screen: All, rows: TINY }],
    ['Today', { Screen: Today, rows: DUE }], ['Today with Overdue', { Screen: Today, rows: OVERDUE }],
    ['Scheduled', { Screen: Scheduled, rows: DUE }], ['Scheduled with Overdue', { Screen: Scheduled, rows: OVERDUE }],
    ['two lists in All', { Screen: All, rows: TWO_LISTS }], ['two lists in Today', { Screen: Today, rows: TWO_LISTS }],
    ['a list that a sync deletes from', { rows: TINY }], ['All while a sync deletes', { Screen: All, rows: TINY }],
    ['Today while a sync deletes', { Screen: Today, rows: OVERDUE }],
    ['a board', { Screen: Board, rows: BOARD }], ['a board that a sync deletes from', { Screen: Board, rows: BOARD }],
  ];
  /** What may store fewer reminders than on time. Known and accepted. */
  const CAN_LOSE: Record<string, (keys: string, name: string, speed: string) => boolean> = {
    'a sync deletes a reminder': (_keys, name) => name.includes('sync'),
    // Its place is not settled yet. If it is shown first, Backspace out of it ends editing. (Within one stall.)
    'in a flat list a row is left and tapped again, or gone back into with Backspace': (keys, name) =>
      /Today|Scheduled/.test(name) && /([A-Z]).+\1|\|<[^|A-Z+]*<[^|A-Z+]*</.test(keys),
    // Backspace can end editing there, too.
    'in "All" Backspace goes through a new row, answered halfway': (keys, name, speed) =>
      name.includes('All') && speed !== 'stalled' && /[|+].*\|.*<.*</.test(keys),
    // The tap is answered, so the user sees another row than on time and types on there.
    'a tap after a Backspace that did nothing': keys => ignored > 0 && /<.*[A-Z+]/.test(keys),
  };
  /** Backspace has led into this deleted reminder. */
  const isBackIn = (uid: string) => [...mockLines['lists'].values()].some(list => list.stays.get(uid)?.isGone);
  // Known, with TITLE_RUNS=600: `Px<-S|-T<<-C🎉|🎉y` in "a list that a sync deletes from", lagging. The field shows
  // the new row without its last letter, which is stored. The default runs don't come across it, nor across three
  // where late JavaScript stores something else than on time: `Bx|T|t|<<<<<T<` and `T~|<<T<<<<t<~x~` in "Today" (the
  // second in "Scheduled", too), `S<~yy|<<<<t|yS` in "two lists in Today". (All screens at once need too much memory.)
  test.each(SCREENS)('with random keys in %s', async (name, options) => {
    const isSynced = name.includes('sync');
    const canDiffer = isSynced || options.rows === OVERDUE;
    let seed = Number(process.env.TITLE_SEED ?? 20261229);
    // `Math.imul`: a plain product loses its low bits, and then the same few runs come back again and again.
    const random: Random = below => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) >> 8) % below;
    const tried = new Set<string>();
    const different: string[] = [];
    let ignoring = 0;
    for (let i = 0; i < RUNS; i++) {
      let keys = 'PSTBC'[random(5)];
      const letters = ['x', 'y', 't', '\u{1F389}', '~', '|', '|', '<', '<', '<', '<', ...(process.env.TITLE_PASTES === '0' ? [] : ['1', '2', '3'])];
      for (let j = 3 + random(12); j > 0; j--) {
        // Not twice in a row: JavaScript hears of both at once here, and to the field a tap elsewhere and
        // back is none. So a title that it shows as emptied stays so, instead of coming back.
        const isTap = random(10) === 0 && !/[A-Z+]$/.test(keys);
        keys += isTap ? 'PSTBC+'[random(6)] : letters[random(letters.length)];
        if (isSynced && random(6) === 0) keys += '-' + 'PSTBC'[random(5)];
      }
      keys += ['', '', '!', '#'][random(4)];
      tried.add(keys);
      const instant = await type(keys, 'instant', options);
      const wasAsked = asked > 0;
      const check = (speed: string, late: string) => {
        // When a sync comes, and what the field knew of the rows above, can change what is typed where.
        // But it is always stored where the field showed it.
        const isSame = canDiffer || ignored || wasAsked || asked || late === instant;
        // Nor may it be fewer reminders.
        const isFewer = late.split(', ').length < instant.split(', ').length &&
          !Object.values(CAN_LOSE).some(isAccepted => isAccepted(keys, name, speed));
        // Those from before the reminder was deleted stay until the screen is left.
        const left = leftovers.filter(what => isBackIn(what.split(' ')[1]));
        if (!isSame || isFewer || unlike || left.length) different.push([`${keys} ${speed}${isFewer ? ', fewer' : ''}`, ...isSame && !isFewer ? [] : ['instant ' + instant, 'late    ' + late], unlike, ...left].filter(Boolean).join('\n  '));
      };
      check('instant', instant);
      for (const [speed, lags] of [['stalled', false], [random, false], [random, true]] as const) {
        const late = await type(keys, speed, { ...options, lags });
        if (ignored) ignoring++;
        check(speed === 'stalled' ? speed : lags ? 'lagging' : 'partly', late);
      }
    }
    expect(tried.size).toBeGreaterThan(RUNS * 0.9);
    if (process.env.TITLE_RUNS) process.stdout.write(`${name}: ${tried.size} sequences, ${different.length} different, a Backspace ignored in ${ignoring} of ${3 * RUNS}\n`);
    expect(different.slice(0, 12).join('\n')).toBe('');
    // In "Today while a sync deletes" it is 3.3 % of 600 runs. 50 of them can have more.
    expect(ignoring).toBeLessThanOrEqual(RUNS * 3 / (name === 'Today while a sync deletes' ? 15 : 20));
  }, process.env.TITLE_RUNS ? 3_600_000 : 60_000);
});

const MIDDLE = [
  // JavaScript names the row the field has gone back to while its title is being changed.
  ['B|fi,|<<;z', others('Parent', '>Sub', 'Beta', 'Gamma', 'fz')],
  ['B|fi|<,<;z', others('Parent', '>Sub', 'Beta', 'Gamma', 'fz')],
  ['B|fi|<<,;z', others('Parent', '>Sub', 'Beta', 'Gamma', 'fz')],
];
test.each(MIDDLE)('an answer in the middle: %s', async (keys, stored) => {
  expect(await type(keys.replace(/[,;]/g, ''), 'instant')).toBe(stored);
  for (const Screen of [List, All]) expect(await type(keys, 'stalled', { Screen })).toBe(stored);
});

test.each([
  ['Bz|egg|ham-B', 'egg, ham'], ['Bz|egg|ham-B!', 'egg, ham'], ['B|x-By', 'xy'],
  // The user goes back into it, and then on.
  ['B|<|egg|ham-B', 'egg, ham'], ['B|<|egg|ham-B!', 'egg, ham'], ['B|<|egg|ham-B#', 'egg, ham'], ['B|<z<<|egg-B', 'egg'],
  // JavaScript has made the new row, and hears only then that the user has gone back out of it.
  ['B|,;<|egg|ham-B', 'egg, ham'], ['B|,;<|-B,;egg|ham', 'egg, ham'], ['C|,;<<<<<<<y-C', ''],
])('what is typed after a reminder that a sync deletes stays: %s', async (keys, added) => {
  const gone = keys.includes('-B') ? 'Beta' : 'Gamma';
  const rows = SHORT.map(([uid, title, parent = '']) => [uid, title, parent, 'Test', TODAY]);
  for (const Screen of [List, All, Today]) {
    const stored = await type(keys, 'stalled', { Screen, rows });
    if (added) expect(stored).toBe(others(...['Parent', '>Sub', 'Beta', 'Gamma'].filter(t => t !== gone), ...added.split(', ')));
    expect([unlike, ...leftovers]).toEqual(['']);
  }
});

test.each([
  ['Bz|egg|ham-B', others('Parent', 'Sub', 'Gamma', 'egg', 'ham')],
  ['B|<|egg|ham-B!', others('Parent', 'Sub', 'Gamma', 'egg', 'ham')],
  ['P|<|egg|ham-P', others('Sub', 'Beta', 'Gamma', 'egg', 'ham')],
])('on a board, what is typed after a card that a sync deletes stays: %s', async (keys, stored) => {
  expect(await type(keys, 'stalled', { Screen: Board, rows: COLUMNS })).toBe(stored);
  expect(unlike).toBe('');
});

test('Backspace into the first reminder, which a sync has deleted, and out of it', async () => {
  expect(await type('A|<<<y-A', 'stalled', { rows: [['A', 'a'], ['B', 'Beta']] })).toBe('Beta');
  expect([unlike, ...leftovers]).toEqual(['']);
});

test.each([
  ['P|<|egg|ham-S', others('Parent', 'Beta', 'Gamma', 'egg', 'ham')],
  // Out of the deleted subtask, and on into its parent.
  ['P|<<<<<y-S', others('Parenty', 'Beta', 'Gamma')],
  ['P|<<<<|x-S', others('Parent', 'Beta', 'Gamma')],
])('Backspace into a subtask that a sync has deleted: %s', async (keys, stored) => {
  expect(await type(keys, 'stalled')).toBe(stored);
  expect([unlike, ...leftovers]).toEqual(['']);
});

/** Two lists in one smart list. "Test" has the first two. */
const TWO = [['A', 'Alpha', '', 'Test', TODAY], ['B', 'Beta', '', 'Test', TODAY], ['C', 'Gamma', '', 'Other', TODAY], ['D', 'Delta', '', 'Other', TODAY]];
test.each([
  ['BxC', 'Alpha, Betax, Delta, Gamma'],
  ['BxCyA', 'Alpha, Betax, Delta, Gammay'],
  ['BxCyAz', 'Alphaz, Betax, Delta, Gammay'],
  ['B|xC|y', 'Alpha, Beta, Delta, Gamma, x, y'],
  // Blank, so it goes, and nothing is typed there any more.
  ['B|Cy', 'Alpha, Beta, Delta, Gammay'],
  // Letters after the tap, which the field hears of later, are still for the first list.
  ['BxC,y;z', 'Alpha, Betaxy, Delta, Gammaz'],
  ['B|C,y;z', 'Alpha, Beta, Delta, Gammaz, y'],
])('a tap from one list to another in a smart list stores the title in the first: %s', async (keys, stored) => {
  for (const Screen of [All, Today]) {
    for (const speed of ['instant', 'stalled'] as const) {
      if (speed === 'instant' && keys.includes(',')) continue;
      expect(await type(keys, speed, { Screen, rows: TWO })).toBe(stored);
      // Before the screen is left.
      expect(edited).toBe(1);
      expect([unlike, ...leftovers]).toEqual(['']);
    }
  }
});

test('Today: a new row goes to its own place once it is left, so Backspace out of it waits for JavaScript', async () => {
  const rows = [['A', 'Alpha', '', 'Test', TODAY], ['B', 'Beta', '', 'Test', TODAY], ['C', 'Gamma', '', 'Test', TODAY]];
  // Due like the others, that is where it was typed: after Beta, as in its list.
  const options = { Screen: Today, rows };
  expect(await type('B|x|<<<y', 'instant', options)).toBe('Alpha, Betay, Gamma');
  // The field stays in the emptied row, and shows that.
  for (const keys of ['B|x|<<<y', 'B|x,;|<<<y']) {
    expect(await type(keys, 'stalled', options)).toBe('Alpha, Beta, Gamma, y');
    expect(ignored).toBe(1);
    expect(unlike).toBe('');
  }
  // The screen shows that place by now.
  expect(await type('B|x|,;<<<y', 'stalled', options)).toBe('Alpha, Betay, Gamma');
});

test('Backspace in the emptied title of a card asks, unless the user has typed on', async () => {
  const options = { Screen: Board, rows: COLUMNS };
  for (const keys of ['B<<<<<x', 'B|<<<<<<x']) {
    // It comes back at once, and the keyboard goes.
    expect(await type(keys, 'instant', options)).toBe(others('Parent', 'Sub', 'Beta', 'Gamma'));
    expect(await type(keys, 'stalled', options)).toBe(others('Parent', 'Sub', 'Gamma', 'x'));
    expect(asked).toBe(1);
    expect(unlike).toBe('');
  }
});

test('a late Backspace leaves editing in the row tapped meanwhile', async () => {
  for (const Screen of [List, All]) {
    expect(await type('B|C,<,;y', 'stalled', { Screen })).toBe(others('Parent', '>Sub', 'Beta', 'Gammay'));
    expect(unlike).toBe('');
  }
});

test('Return on an emptied title ends editing, also when a sync has deleted that reminder', async () => {
  for (const Screen of [List, All]) {
    expect(await type('B<<<<|-B,;x', 'stalled', { Screen })).toBe(others('Parent', '>Sub', 'Gamma'));
  }
});

test('All: Backspace out of a row from the add button waits for JavaScript, and no letter is lost', async () => {
  expect(await type('+t|<<<x', 'instant', { Screen: All })).toBe(others('Parent', '>Sub', 'Beta', 'Gammax'));
  // The field stays in the emptied row, and shows that.
  expect(await type('+t|<<<x', 'stalled', { Screen: All })).toBe(others('Parent', '>Sub', 'Beta', 'Gamma', 'x'));
  expect(ignored).toBe(1);
});

test('text for a row that a sync has deleted goes into no other', async () => {
  // Backspace has gone to "Sub", which JavaScript doesn't have any more.
  for (const keys of ['P|<<x-S', 'P|<x-S', 'P|<|y-S']) {
    expect(await type(keys, 'stalled')).toBe(others('Parent', 'Beta', 'Gamma', ...keys.includes('|y') ? ['y'] : []));
    expect(leftovers).toEqual([]);
  }
});

test('TitleCasesTest.kt has the same cases', async () => {
  const lines: string[] = [];
  const refused = [Today, Scheduled].flatMap(Screen => REFUSED.map(([what, keys, stored]): typeof MORE[0] => [what, keys, stored, { Screen, rows: FLAT }]));
  for (const [, keys, , options = {}] of [...FIXED, ...MORE, ...refused] as typeof MORE) {
    for (const speed of ['instant', 'stalled'] as const) {
      mockTrace = [];
      await type(keys, speed, options);
      lines.push(`case\t${optionsOf(options)}${keys} ${speed}`, ...mockTrace);
    }
  }
  for (const [, keys, , options = {}] of PASTED) {
    mockTrace = [];
    await type(keys, 'stalled', options);
    lines.push(`case\t${optionsOf(options)}${keys} pasted`, ...mockTrace);
  }
  for (const [keys] of MIDDLE) {
    mockTrace = [];
    await type(keys, 'stalled');
    lines.push(`case\t${keys} middle`, ...mockTrace);
  }
  mockTrace = [];
  await type('B|milk|<<<<<<,;|egg', 'stalled', { Screen: Today, rows: FLAT });
  lines.push('case\tToday, an answer after the Backspace that did nothing', ...mockTrace);
  const text = lines.join('\n') + '\n';
  if (process.env.UPDATE_TITLE_CASES) writeFileSync(CASES, text);
  expect(readFileSync(CASES, 'utf8')).toBe(text);
});
