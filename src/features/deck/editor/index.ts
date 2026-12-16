/**
 * Deck description editing (F1b). Consumers (task K2) import from here:
 * - `DescriptionEditor`: rich text (TipTap in a WebView), read-only inline or full-screen editing;
 * - `MarkdownDescriptionField`: plain Markdown ("Edit as Markdown");
 * - `chooseEditorMode` / `findLossyConstructs`: which of the two a description needs;
 * - `decideSave`: write only when the user really edited.
 */
export { DescriptionEditor, type DescriptionEditorProps, type DescriptionEditorRef } from './DescriptionEditor';
export { decideSave, isDirty, type SaveDecision } from './dirty';
export { openLinkNatively, promptForLink } from './links';
export {
  chooseEditorMode,
  type DescriptionEditorMode,
  findLossyConstructs,
  type LossyConstruct,
  type LossyKind,
} from './lossy';
export {
  MarkdownDescriptionField,
  type MarkdownDescriptionFieldProps,
  type MarkdownDescriptionFieldRef,
} from './MarkdownDescriptionField';
export type { EditorSnapshot } from './session';
export type { DescriptionLayout, ToolbarCommand } from './types';
