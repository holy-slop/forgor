import type { TitleEvent, TitlePlace } from '../../../modules/forgor-compose';
import type { EditedRow } from './handoffTypes';

/** The mounted editor of a row. */
export interface LineEditor {
  change(title: string): void;
  focus(focused: boolean): void;
}

/** One stay of the field in a row. */
export interface TitleRow extends TitlePlace {
  readonly id: number;
  /** None: the app has stopped editing, but the user is still typing. */
  readonly uid?: string;
  /** The title the row had when the field came. */
  readonly title: string;
  /** The newest title known. */
  last: string;
  isLeft?: boolean;
  editor?: LineEditor;
}

/** What the app does with a row's title, also without a mounted editor. */
export interface TitleApp {
  change(uid: string, title: string): void;
  /** Return, and Backspace in a blank row. They tell which row is edited now. */
  submit(uid: string, title: string): EditedRow | undefined | void;
  backspace(uid: string): EditedRow | undefined | void;
  /** The field, which has the focus, has gone on to this row. A mounted editor says so itself. */
  focus(uid: string): void;
  /** The field is no longer in this row. Its last title. */
  leave(uid: string, title: string): void;
  /** Puts a title into the field. */
  write(row: TitleRow, title: string): void;
}

const isHalf = (char: string | undefined) => char !== undefined && char >= '\uD800' && char <= '\uDBFF';

/** The same typing on the title the row really has; the letters deleted beyond it count for no other row. */
function typedIn({ title, used }: TitleRow, { deleted, added }: TitleEvent) {
  let end = Math.max(0, title.length - Math.max(0, deleted - used));
  if (isHalf(title[end - 1])) end--;
  return title.slice(0, end) + added;
}

/**
 * Follows the Android title field, which runs ahead of the app (the rules are in TitleLines.kt): replays its
 * events in order on the real rows. Each is dealt with at once, without waiting for React to render the row
 * it is for. So a tap that comes in the same go finds everything typed before it done.
 */
export class TitleLines {
  private app?: TitleApp;
  /** The row that has the field. */
  private row: TitleRow = { id: 0, move: -1, line: 0, used: 0, title: '', last: '' };
  /** By move, the row the field was in last. */
  private readonly rows = new Map<number, TitleRow>();
  /** The newest stay in each row. */
  private readonly stays = new Map<string, TitleRow>();
  private ids = 0;
  private isFocused = false;
  /** The newest event dealt with. `settle` can be ahead of `receive`. */
  private n = 0;

  /** `onChange`: the row or the focus is another one. */
  constructor(private readonly onChange: () => void) {}

  connect(app: TitleApp) {
    this.app = app;
  }

  get hasFocus() {
    return this.isFocused;
  }

  private at(place: TitlePlace, { uid, title }: Partial<EditedRow> = {}): TitleRow {
    return { ...place, id: ++this.ids, uid, title: title ?? '', last: title ?? '' };
  }

  /** The row the field has to go to for `uid`. If its own events haven't led it there, that is a move. */
  rowOf(uid: string, title: string): TitleRow {
    return this.row.uid === uid ? this.row : this.at({ move: this.row.move + 1, line: 0, used: 0 }, { uid, title });
  }

  /** The field has gone to the row that `rowOf` gave. */
  enter(row: TitleRow) {
    const old = this.row;
    if (row === old) return;
    this.follow(row);
    this.rows.delete(row.move - 3);
    old.isLeft = true;
    // Letters typed into a new, blank row can still arrive, so it isn't finished with yet.
    if (old.uid !== undefined && (old.title || old.last)) this.app?.leave(old.uid, old.last);
  }

  private follow(row: TitleRow) {
    this.know(row);
    this.row = row;
  }

  private know(row: TitleRow) {
    this.rows.set(row.move, row);
    if (row.uid !== undefined) this.stays.set(row.uid, row);
  }

  attach(row: TitleRow, editor: LineEditor) {
    row.editor = editor;
    if (row.last !== row.title) editor.change(row.last);
  }

  receive = (event: TitleEvent) => {
    const { app } = this;
    if (!app) return;
    const { n, move, line, kind } = event;
    if (kind === 'focus' || kind === 'blur') {
      const { uid, last, editor } = this.row;
      this.isFocused = kind === 'focus';
      if (editor) editor.focus(this.isFocused);
      else if (!this.isFocused && uid !== undefined) app.leave(uid, last);
      this.onChange();
      return;
    }
    if (n <= this.n) return;
    this.n = n;
    let row = this.rows.get(move);
    if (!row || row.line !== line) return;
    const isLate = row !== this.row;
    // More was deleted than the title had: the blank row goes, and the field is in the one above.
    while (!isLate && row.uid !== undefined && event.deleted - row.used > row.title.length) {
      row.last = '';
      if (!row.editor && this.isFocused) app.focus(row.uid);
      const used = row.used + row.title.length + 1;
      row = this.at({ move, line, used }, app.backspace(row.uid) ?? undefined);
      this.follow(row);
      this.onChange();
    }
    const { uid } = row;
    if (uid === undefined) return;
    const title = typedIn(row, event);
    const isNews = title !== row.last;
    row.last = title;
    if (kind === 'return') {
      if (!row.editor && !isLate && this.isFocused) app.focus(uid);
      const next = this.at({ move, line: line + 1, used: 0 }, app.submit(uid, title) ?? undefined);
      if (isLate) this.know(next);
      else this.follow(next);
      this.onChange();
    } else if (!isNews) {
      return;
    } else if (!isLate) {
      if (row.editor) row.editor.change(title);
      else app.change(uid, title);
    } else if (uid === this.row.uid) {
      this.row.last = title;
      app.write(this.row, title);
    } else if (row.isLeft) app.leave(uid, title);
    else app.change(uid, title);
  };

  /** Deals with what the field has and hasn't told yet: afterwards may be too late. */
  settle(typed: TitleEvent[] | null) {
    typed?.forEach(this.receive);
  }

  /** The title of a row now, from what the field has or else from what it last told. */
  read(asked: TitleRow, typed: TitleEvent[] | null): string {
    // The field can have been back there without the row's editor being mounted anew.
    const stay = this.stays.get(asked.uid!);
    const row = stay && stay.id > asked.id ? stay : asked;
    const event = typed?.find(e => e.n > this.n && e.move === row.move && e.line === row.line);
    if (!event || row !== this.rows.get(row.move)) return row.last;
    return event.deleted - row.used > row.title.length ? '' : typedIn(row, event);
  }
}
