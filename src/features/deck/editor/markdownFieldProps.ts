export interface MarkdownDescriptionFieldProps {
  /** The server text. */
  markdown: string;
  /** Identity of the document; a new key resets the field to `markdown` (or `draft`). */
  docKey: string;
  /** A draft the caller holds for this `docKey`, shown instead of `markdown`. */
  draft?: string | null;
  placeholder?: string;
  autoFocus?: boolean;
  /** Every change, as typed (raw Markdown). */
  onChange?: (markdown: string) => void;
  onFocusChange?: (focused: boolean) => void;
}
