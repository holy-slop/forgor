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
  onChange?: (text: string) => void;
}

export interface ListPickerProps {
  value: string;
  lists: readonly TaskList[];
  onChange: (listId: string) => void;
}

export interface SubtaskListProps {
  subtasks: readonly Task[];
  pending: readonly string[];
  /** iOS: the text still in the field is part of the draft. Android's field keeps it itself, for Done (`sheetFields.ts`). */
  typed?: string;
  onType?: (text: string) => void;
  onOpen: (uid: string) => void;
  onAdd: (title: string) => void;
  accent: string;
}
