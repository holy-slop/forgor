import type { AddEvent } from '../../../modules/forgor-compose';

export interface AddLinesApp {
  /** What is typed in the line now. */
  text(text: string): void;
  /** Return: the line, which the field has already emptied itself of. */
  add(text: string): void;
  focus(focused: boolean): void;
}

/**
 * Follows the Android add field, which runs ahead of the app (the rules are in AddLines.kt). A line counts
 * once, whether its event is heard or it is read from the field (`collect`), and in the order it was typed.
 */
export class AddLines {
  /** The last event dealt with. */
  private n = 0;
  private line = 0;
  private typed = '';
  /** What was taken out of which line. The field carries it out later than it is asked for. */
  private readonly uses: { line: number; text: string }[] = [];

  /** For the field's `heard`. */
  returned = 0;

  constructor(private readonly app: () => AddLinesApp) {}

  hear(event: AddEvent): void {
    // Not in what `collect` reads, so it may still be news.
    if (event.kind === 'focus' || event.kind === 'blur') return this.app().focus(event.kind === 'focus');
    if (event.n <= this.n) return;
    this.n = event.n;
    const text = this.withoutUsed(event);
    if (event.kind === 'text') {
      this.line = event.line;
      this.typed = text;
      this.app().text(text);
      return;
    }
    this.returned = event.n;
    this.line = event.line + 1;
    this.typed = '';
    // Return on what a suggestion was chosen for at the same moment. It isn't Return in an empty field.
    if (text || !event.text) this.app().add(text);
  }

  /**
   * Deals with the lines whose events are still on their way, before Done. Text that is left without Return
   * is dropped, as on iOS; to add it as well, pass it to `app().add` here.
   */
  collect(pending: readonly AddEvent[] | null): void {
    for (const event of pending ?? []) if (event.kind === 'return') this.hear(event);
  }

  /** The text typed so far was for something else, a suggestion: for the field's `use`. */
  use(): [line: number, text: string] {
    const used = { line: this.line, text: this.typed };
    this.uses.push(used);
    this.typed = '';
    return [used.line, used.text];
  }

  private withoutUsed({ line, uses, text }: AddEvent): string {
    for (const used of this.uses.slice(uses)) {
      if (used.line !== line) continue;
      if (text.startsWith(used.text)) text = text.slice(used.text.length);
      else if (used.text.startsWith(text)) text = '';
    }
    return text;
  }
}
