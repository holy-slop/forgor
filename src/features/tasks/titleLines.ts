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
  /** None: the app has stopped editing, or the field is on its way to another row. */
  readonly uid?: string;
  /** The title the row had when the field came. */
  readonly title: string;
  /** The newest title known. */
  last: string;
  /** Return didn't lead anywhere: what the field takes for a new row is still this one. */
  isSame?: boolean;
  isLeft?: boolean;
  editor?: LineEditor;
}

/** What the app does with a row's title, also without a mounted editor. */
export interface TitleApp {
  change(uid: string, title: string): void;
  /** Return, and Backspace in a blank row, which has led the field `to` another. They tell which row is edited now. */
  submit(uid: string, title: string): EditedRow | undefined | void;
  backspace(uid: string, to?: string): EditedRow | undefined | void;
  /** The field, which has the focus, has gone on to this row. A mounted editor says so itself. */
  focus(uid: string): void;
  /** The field is no longer in this row. Its last title. */
  leave(uid: string, title: string): void;
  /** Puts a title into the field. */
  write(row: TitleRow, title: string): void;
}

/**
 * Follows the Android title field, which runs ahead of the app (the rules are in TitleLines.kt): replays its
 * events in order. Each is dealt with at once, without waiting for React to render the row it is for. So a
 * tap that comes in the same go finds everything typed before it done.
 */
export class TitleLines {
  private app?: TitleApp;
  /** The row that has the field. */
  private row: TitleRow = { id: 0, move: -1, line: 0, title: '', last: '' };
  /** By move, the row the field was in last. */
  private readonly rows = new Map<number, TitleRow>();
  /** The newest stay in each row. */
  private readonly stays = new Map<string, TitleRow>();
  /** The rows the field has started, by its own names for them. */
  private readonly made = new Map<string, string>();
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
    return this.row.uid === uid ? this.row : this.at({ move: this.row.move + 1, line: 0 }, { uid, title });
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
    const row = this.rows.get(move);
    if (!row || row.line !== line) return;
    const { uid } = row;
    const title = this.titleIn(row, event);
    if (uid === undefined || title === undefined) return;
    const isLate = row !== this.row;
    const isNews = title !== row.last;
    row.last = title;
    if (kind === 'return' || kind === 'up') {
      const place = { move, line: line + 1 };
      const next = kind === 'return' ? this.submitted(app, uid, title, place) : this.wentUp(app, uid, event.to, place, isLate);
      if (isLate) this.know(next);
      else {
        this.follow(next);
        // Now, not once React has rendered that row: until the app hears it, the row before isn't done with.
        if (this.isFocused && next.uid !== undefined) app.focus(next.uid);
      }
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

  private submitted(app: TitleApp, uid: string, title: string, place: TitlePlace): TitleRow {
    const next = app.submit(uid, title) ?? undefined;
    const isSame = next?.uid === uid;
    if (next && !isSame) this.made.set(`+${place.move}.${place.line}`, next.uid);
    return { ...this.at(place, next), isSame };
  }

  private wentUp(app: TitleApp, uid: string, name: string | null, place: TitlePlace, isLate: boolean): TitleRow {
    const to = name === null ? undefined : this.made.get(name) ?? name;
    // The app is in another row by now, and stays there.
    if (isLate) return { ...this.at(place, to === undefined ? undefined : { uid: to, title: '' }), isLeft: true };
    const next = app.backspace(uid, to) ?? undefined;
    // That row has gone, or the app refuses. The field must not type its title into another, so it is moved.
    return this.at(place, to === undefined || next?.uid === to ? next : undefined);
  }

  /** The title of the row after this event. None if the field was in no row, or in another. */
  private titleIn(row: TitleRow, { row: name, text }: TitleEvent) {
    if (name === null) return undefined;
    if (name.startsWith('+')) return row.isSame ? row.title + text : text;
    return name === row.uid ? text : undefined;
  }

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
    return event && row === this.rows.get(row.move) ? this.titleIn(row, event) ?? row.last : row.last;
  }
}
