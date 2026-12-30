import type { Task, TaskList } from '../../../model';

export interface FieldTextProps {
  testID: string;
  /** VoiceOver label. */
  label: string;
  initial?: string;
  placeholder: string;
  multiline?: boolean;
  autoFocus?: boolean;
  url?: boolean;
  clearOnSubmit?: boolean;
  /** Changing it empties the field (a suggestion was used instead of typing). */
  resetKey?: number;
  onChange?: (text: string) => void;
  onSubmitText?: (text: string) => void;
}

export interface ListPickerProps {
  value: string;
  lists: readonly TaskList[];
  onChange: (listId: string) => void;
}

export interface SubtaskListProps {
  subtasks: readonly Task[];
  pending: readonly string[];
  onOpen: (uid: string) => void;
  onAdd: (title: string) => void;
  accent: string;
}
