import type { TitleEvent, TypedTitle } from '../../../modules/forgor-compose';

/** The editor of one row, for the one line its title is typed in. */
export interface LineEditor {
  change(title: string): void;
  submit(title: string): void;
  backspace(): void;
  focus(focused: boolean): void;
  /** Its last letters, which arrived when the field was already in another row. */
  late(title: string): void;
}

/** The same typing on top of the title the row really has. The field had to guess it, or knew none. */
const rebase = (title: string, { base, text }: TypedTitle) =>
  text.startsWith(base) ? title + text.slice(base.length) : text;

/**
 * Hands what the Android title field reports to the row it was typed in.
 *
 * The field goes on to the next line by itself at Return, and at Backspace in a blank row, so the user can
 * be typing titles whose rows don't exist yet. Those events wait here until the row has its editor. The
 * field also reports the last letters of a line the app has already left; they go to the row they belong to.
 */
export class TitleLines {
  private waiting: TitleEvent[] = [];
  private readonly rows = new Map<number, {
    title: string;
    /** The newest text known, and the newest the editor was told. */
    last: string;
    told?: string;
    ended: boolean;
    editor: LineEditor;
  }>();
  /** The line of the row that has the field. */
  private line = -1;

  constructor(private readonly onFocus: (focused: boolean) => void) {}

  /** `line` starts with the title of a row, whose editor gets everything typed in it so far. */
  open(line: number, title: string, editor: LineEditor) {
    this.line = line;
    this.rows.set(line, { title, last: title, ended: false, editor });
    this.rows.delete(line - 4);
    const waiting = this.waiting;
    this.waiting = [];
    waiting.forEach(this.receive);
  }

  receive = (event: TitleEvent) => {
    const { line, kind } = event;
    if (line > this.line) {
      this.waiting.push(event);
      return;
    }
    if (kind === 'focus' || kind === 'blur') {
      this.onFocus(kind === 'focus');
      this.rows.get(this.line)?.editor.focus(kind === 'focus');
      return;
    }
    const row = this.rows.get(line);
    // One Return can arrive twice.
    if (!row || row.ended) return;
    row.ended = kind !== 'text';
    const title = rebase(row.title, event);
    const isNews = title !== row.told;
    row.last = row.told = title;
    if (line < this.line) {
      if (isNews) row.editor.late(title);
    } else if (kind === 'text') row.editor.change(title);
    else if (kind === 'return') row.editor.submit(title);
    else if (kind === 'backspace') row.editor.backspace();
  };

  /** The title of a line, from what the field holds now or else from what it last reported. */
  read(line: number, typed: TypedTitle | null): string | undefined {
    const row = this.rows.get(line);
    if (row && !row.ended && typed?.line === line) row.last = rebase(row.title, typed);
    return row?.last;
  }

  wrote(line: number, title: string) {
    const row = this.rows.get(line);
    if (row) row.last = title;
  }
}
