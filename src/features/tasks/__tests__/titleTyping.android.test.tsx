import { readFileSync, writeFileSync } from 'node:fs';
import { act, useImperativeHandle, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { createRoot } from 'test-renderer';

import { ReorderableList, type TitleEvent, type TitleFieldProps } from '../../../../modules/forgor-compose';
import { LocalMeta, MemoryKeyValueStore } from '../../../data/local';
import { createList } from '../../../data/store/lists';
import { MemorySyncStore } from '../../../data/sync/store';
import { Workspace } from '../../../data/workspace';
import type { VisibleRow } from '../../../model';
import { EditableTitle } from '../EditableTitle';
import type { LatestList } from '../handoffTypes';
import { useListRows } from '../list/useListRows';
import { useKeyboardHandoff } from '../useKeyboardHandoff';
import { useRowActions } from '../useRowActions';

/*
 * Typing while JavaScript is stalled must store what it stores when JavaScript answers every key at once.
 * The app's JavaScript and store are the real ones, the native field is a port of TitleLines.kt.
 *
 * Every call to the port in the fixed cases is also kept in titleCases.txt, with its answer, and
 * TitleCasesTest.kt replays that file on the Kotlin. So the port can't drift from it unnoticed. After a
 * change to both: `UPDATE_TITLE_CASES=1 npx jest --selectProjects android titleTyping`.
 */

const ZWSP = '\u200B';
const CASES = 'modules/forgor-compose/android/src/test/resources/titleCases.txt';

interface Place { move: number; line: number; used: number; title: string }

const cut = (title: string, deleted: number) => {
  const end = title.length - deleted;
  return end > 0 && /[\uD800-\uDBFF]/.test(title[end - 1]) ? end - 1 : end;
};
const commonPrefix = (a: string, b: string) => {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return i > 0 && /[\uD800-\uDBFF]/.test(a[i - 1]) ? i - 1 : i;
};

/** TitleLines.kt, line by line, and what TitleFieldView does with it. The caret is always at the end. */
class NativeField {
  private n = 0;
  private move = -1;
  private line = 0;
  private used = 0;
  private title = '';
  private kept = 0;
  private text = '';
  private above: string[] = [];
  private named: Place = { move: -1, line: 0, used: 0, title: '' };
  private log: TitleEvent[] = [];

  holds = '';
  events: TitleEvent[] = [];
  props!: TitleFieldProps;
  constructor(private readonly trace: string[]) {
    trace.push('field');
  }

  private event(n: number, kind: TitleEvent['kind']): TitleEvent {
    const { move, line, used, title, kept, text } = this;
    return { n, move, line, kind, deleted: used + title.length - kept, added: text.slice(kept) };
  }
  private tell(kind: TitleEvent['kind']) {
    const event = this.event(++this.n, kind);
    if (kind === 'return' || kind === 'moved') this.log.push(event);
    this.events.push(event);
  }
  private get held() { return this.text || ZWSP; }
  private get shown() {
    const { move, line, used, title } = this.named;
    if (line === this.line) return used === this.used ? undefined : '';
    const end = this.log.find(e => e.move === move && e.line === line);
    if (!end || end.deleted - used > title.length) return '';
    return title.slice(0, cut(title, end.deleted - used)) + end.added;
  }
  private start(used: number, title: string) {
    this.used = used;
    this.title = title;
    this.kept = title.length;
    this.text = title;
  }
  private passBlank() { this.start(this.used + this.title.length + 1, this.above.pop() ?? ''); }

  private name(place: Place, above: string | undefined): string | undefined {
    const { move, line, used, title } = place;
    const isNew = move !== this.named.move || line !== this.named.line || used !== this.named.used;
    const isMove = move > this.move;
    if (isMove && this.move >= 0) this.tell('moved');
    if (isNew) this.named = place;
    this.log = this.log.filter(e => e.move === move ? e.line >= line : e.move === move - 1);
    if (isMove) {
      this.move = move;
      this.line = line;
    } else if (line !== this.line) return undefined;
    if (isNew || used === this.used) this.above = above === undefined ? [] : [above];
    if (!isNew) return undefined;
    const before = this.text;
    let deleted = isMove ? 0 : this.used + this.title.length - this.kept - used;
    const added = isMove ? '' : this.text.slice(this.kept);
    this.start(used, title);
    while (deleted > this.title.length) {
      deleted -= this.title.length + 1;
      this.passBlank();
    }
    this.kept = cut(this.title, deleted);
    this.text = this.title.slice(0, this.kept) + added;
    return isMove || this.text !== before ? this.held : undefined;
  }
  private edited(raw: string): string | undefined {
    const typed = raw.replaceAll(ZWSP, '');
    if (raw === '' && this.text === '') {
      this.passBlank();
      this.tell('text');
      return this.held;
    }
    if (typed !== this.text) {
      this.change(typed);
      this.tell('text');
    }
    return raw === '' ? this.held : undefined;
  }
  private change(text: string) {
    this.kept = Math.min(this.kept, commonPrefix(this.text, text));
    this.text = text;
  }
  private go(): string {
    this.tell('return');
    this.above.push(this.text);
    this.line++;
    this.start(0, '');
    return this.held;
  }

  /** Runs one call, writes its answer into the field and publishes, as TitleFieldView does. */
  private call(what: (string | number)[], run: () => string | undefined) {
    const known = this.events.length;
    const text = run();
    if (text !== undefined) this.holds = text;
    this.props.typed!.value = [...this.log, this.event(this.n, 'text')];
    this.trace.push(what.join('\t'), ['=', this.holds.replace(ZWSP, '.'), this.shown ?? '-'].join('\t'),
      ...this.events.slice(known).map(e => ['>', e.n, e.move, e.line, e.kind, e.deleted, e.added].join('\t')));
  }
  update(props: TitleFieldProps) {
    this.props = props;
    const { move, line, used, title, above } = props;
    this.call(['name', move, line, used, title, above ?? '-'], () => this.name({ move, line, used, title }, above));
  }
  key(key: string) {
    this.call(['key', key], () => {
      if (key === '|') return this.go();
      this.holds = key === '<' ? this.holds.slice(0, -1) : this.holds + key;
      return this.edited(this.holds);
    });
  }
  focus() { this.call(['focus'], () => { this.tell('focus'); return undefined; }); }
}

let mockField: NativeField | undefined;
let mockTrace: string[] = [];
const mockCreate = () => new NativeField(mockTrace);
jest.mock('../../../../modules/forgor-compose', () => {
  const React = jest.requireActual('react');
  function TitleField({ ref, ...props }: TitleFieldProps) {
    const [field] = React.useState(() => mockCreate());
    React.useImperativeHandle(ref, () => ({ blur: async () => {}, setTitle: async () => {} }));
    React.useLayoutEffect(() => { field.update(props); });
    React.useLayoutEffect(() => {
      mockField = field;
      field.focus();
      return () => { if (mockField === field) mockField = undefined; };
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

const SHORT = [['P', 'Parent'], ['S', 'Sub', 'P'], ['B', 'Beta'], ['C', 'Gamma']];

async function openList(rows: string[][]) {
  const workspace = new Workspace({ records: new MemorySyncStore(), meta: new LocalMeta(new MemoryKeyValueStore()) });
  await workspace.start();
  let listId = '';
  workspace.store.transact(tx => {
    listId = createList(tx, { name: 'Test', color: '#007AFF' });
    rows.forEach(([uid, title, parentUid], i) => {
      const id = tx.newId();
      tx.put('tasks', id, { id, listId, task: { completed: false, tags: [], sortOrder: (i + 1) * 1024, uid, title, ...(parentUid ? { parentUid } : {}) } });
    });
  });
  return workspace.listSession(listId);
}
type Source = Awaited<ReturnType<typeof openList>>;

const none: ReadonlySet<string> = new Set();
type Hands = { tap(uid: string): void; add(): void };

/** The parts of a list screen that take part in typing. */
function Screen({ source, hands }: { source: Source; hands: { current: Hands } }) {
  const state = useSyncExternalStore(source.subscribe, source.getSnapshot).ui;
  const latest: LatestList = useRef({ state, rows: [] as VisibleRow[] });
  const { drafts, retiringUid, retiring, editing } = useKeyboardHandoff(source, latest);
  const { rows, targets, shown } = useListRows({ state, retiring, retiringUid, lingering: none, sort: 'manual', ready: true });
  useLayoutEffect(() => { latest.current = { state, rows }; }, [state, rows, latest]);
  const actions = useRowActions({ controller: source, latest, targets, editing, drafts, linger: () => {}, readOnly: false, accent: '' });
  useImperativeHandle(hands, () => ({
    tap: actions.startEditing,
    add: () => { editing.handOffToNewRow(); source.dispatch({ type: 'addAtEnd' }); },
  }), [actions, editing, source]);
  const { editingUid } = state;
  const above = rows[rows.findIndex(r => r.uid === editingUid) - 1]?.task.title;
  return (
    <ReorderableList data={shown} keyExtractor={r => r.uid} estimatedItemSize={56} editing={editingUid}
      renderItem={({ uid, task }) => uid !== editingUid ? <></> : (
        <EditableTitle uid={uid} initialTitle={drafts.get(uid) ?? task.title} titleAbove={above} drafts={drafts}
          blocked={actions.blocked} registerField={actions.registerField} onSubmitTitle={actions.submitTitle}
          onBlurTitle={actions.blurTitle} onFocusTitle={actions.focusTitle} onBackspaceEmpty={actions.backspaceEmpty} />
      )} />
  );
}

type Random = (below: number) => number;
/** JavaScript answers every key at once, none before the last one, or now and then some of them. */
type Speed = 'instant' | 'stalled' | Random;

/**
 * Types `keys` and gives the stored titles, a subtask's with a ">". A capital taps that row, `|` is Return,
 * `<` Backspace, `+` the add button. A last `!` leaves the screen, a last `#` the app, before JavaScript
 * hears of the keys it doesn't know yet.
 */
async function type(keys: string, speed: Speed, rows = SHORT) {
  const source = await openList(rows);
  const hands = { current: {} as Hands };
  let background = () => {};
  const listen = jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    background = () => listener('background');
    return { remove() {} } as ReturnType<typeof AppState.addEventListener>;
  });
  const root = createRoot();
  await act(async () => root.render(<Screen source={source} hands={hands} />));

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
    do await deliver(); while (mockField?.events.length);
  };
  let isTapped = false;
  for (const key of keys) {
    if (key === '!' || key === '#') {
      await act(async () => {
        queue.splice(0).forEach(event => event());
        if (key === '#') background();
        else root.render(<></>);
      });
    } else if (/[A-Z+]/.test(key)) {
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
      if (speed === 'instant') await settle();
      else if (speed !== 'stalled' && speed(3) === 0) await deliver(1 + speed(4));
    }
  }
  if (!/[!#]$/.test(keys)) await settle();
  await act(async () => root.unmount());
  listen.mockRestore();
  const { tasks } = source.getSnapshot().ui;
  return Object.values(tasks).sort((a, b) => a.sortOrder - b.sortOrder).map(t => (t.parentUid ? '>' : '') + t.title).sort().join(', ');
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
  ['through the subtask into the parent', 'P|<<<<<<y', others('Pareny', '>Sub', 'Beta', 'Gamma')],
  ['back into a subtask, then a Return', 'P|<<|m', others('Parent', '>Su', '>m', 'Beta', 'Gamma')],
  ['back through a new row', 'B|x|<<<y', others('Parent', '>Sub', 'Betay', 'Gamma', 'x')],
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

beforeEach(() => { mockTrace = []; });

describe('stores the same however late JavaScript is', () => {
  test.each(FIXED)('%s: %s', async (_what, keys, stored) => {
    expect(await type(keys, 'instant')).toBe(stored);
    expect(await type(keys, 'stalled')).toBe(stored);
  });

  test('with random keys', async () => {
    const rows = [['P', 'Parent'], ['S', 'Sub one of two', 'P'], ['T', 'Two', 'P'], ['B', 'Beta'], ['C', 'Gamma and more']];
    let seed = 20261229;
    const random: Random = below => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 8) % below;
    const different: string[] = [];
    for (let i = 0; i < 300; i++) {
      let keys = 'PSTBC'[random(5)];
      for (let j = 3 + random(10); j > 0; j--) keys += random(9) === 0 ? 'PSTBC+'[random(6)] : 'xyto||<<<'[random(9)];
      keys += ['', '', '!', '#'][random(4)];
      const instant = await type(keys, 'instant', rows);
      for (const speed of ['stalled', random] as const) {
        const late = await type(keys, speed, rows);
        if (late !== instant) different.push(`${keys} ${speed === 'stalled' ? speed : 'partly'}\n  instant ${instant}\n  late    ${late}`);
      }
    }
    expect(different.slice(0, 12).join('\n')).toBe('');
  });
});

test('TitleCasesTest.kt has the same cases', async () => {
  const lines: string[] = [];
  for (const [, keys] of FIXED) {
    for (const speed of ['instant', 'stalled'] as const) {
      mockTrace = [];
      await type(keys, speed);
      lines.push(`case\t${keys} ${speed}`, ...mockTrace);
    }
  }
  const text = lines.join('\n') + '\n';
  if (process.env.UPDATE_TITLE_CASES) writeFileSync(CASES, text);
  expect(readFileSync(CASES, 'utf8')).toBe(text);
});
