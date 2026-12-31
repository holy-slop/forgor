export interface CardDescriptionProps {
  /** The card's server text. */
  markdown: string;
  /** The current value (the sheet's draft). */
  draft: string;
  onChange(markdown: string): void;
  docKey: string;
  /** The field lost focus. */
  onBlur?(): void;
}
