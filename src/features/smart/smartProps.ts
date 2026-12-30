import type { ReactNode } from 'react';

import type { SmartListDefinition } from '../../data/local';
import type { DueCard } from '../../data/store/selectors';
import type { TaskList } from '../../model';
import { clearAgeLabel } from '../../ui/components/confirm';
import { DEFAULT_LIST_COLOR } from '../../ui/color';
import type { HomeServices } from '../home/useHome';
import type { DetailsTarget } from '../tasks/details/session';
import type { Section } from './sections';
import type { useSmartRows } from './useSmartRows';

export type Remove = (listId: string, uid: string) => void;
export type CardAction = (card: DueCard, done: boolean) => void;

export interface SearchResultsProps {
  remove: Remove;
  query: string;
  services: HomeServices;
  details: (target: DetailsTarget) => void;
}

export interface ResultsProps {
  remove: Remove;
  results: ReturnType<typeof useSmartRows>;
  services: HomeServices;
  details: (target: DetailsTarget) => void;
  card?: CardAction;
  add?: (s: Section) => void;
  search?: boolean;
  inline?: boolean;
  /** Rows after the reminders (a tag view's Deck cards); when present, the view is not empty. */
  more?: ReactNode;
}

/** What a results view without any row says. */
export const emptyResults = (search?: boolean) => search
  ? { symbol: 'magnifyingglass', title: 'No Results', message: 'Try another title, note or tag.' } as const
  : { symbol: 'checklist', title: 'No Reminders', message: 'There are no reminders here.' } as const;

/** A section's heading. `list` is the one it belongs to, if any; `add` whether the view adds in its sections. */
export function sectionHeading(group: Section, list: TaskList | undefined, add: boolean) {
  return {
    title: group.title ?? list?.name ?? 'Reminders',
    color: list?.color || DEFAULT_LIST_COLOR,
    plus: add && !list?.readOnly && !!(list || group.day),
  };
}

/** The line below a dated card's title. */
export const cardCaption = (card: DueCard, due: string) => 'Board · ' + card.boardTitle + ' · ' + due;

/** What deleting a reminder with subtasks from the results asks. */
export const subtreeMessage = (count: number) => `This will also delete ${count} subtask${count === 1 ? '' : 's'}.`;

export interface SmartMenuProps {
  locked: boolean;
  inline: boolean;
  show: boolean;
  /** The extra tags a tag view also matches. */
  tags: string[];
  /** The tag view's own tag. */
  tagKey: string;
  kind: { tag: boolean; all: boolean; completed: boolean };
  hasDefinition: boolean;
  /** Every tag on the account's tasks, offered as "also match". */
  tagChoices: string[];
  refresh: () => void;
  run: (action: () => Promise<void>) => Promise<void>;
  setInline: (value: boolean) => void;
  setShow: (value: boolean) => void;
  setTags: (value: string[]) => void;
  setConfirm: (value: number | 'delete') => void;
  edit: () => void;
}

/** The tags a tag view can also match, its own left out. */
export const alsoTags = ({ tags, tagChoices, tagKey }: Pick<SmartMenuProps, 'tags' | 'tagChoices' | 'tagKey'>) =>
  [...new Set([...tags, ...tagChoices])].filter((t) => t.toLowerCase() !== tagKey.toLowerCase());

export interface SmartConfirmProps {
  choice: number | 'delete' | undefined;
  cancel: () => void;
  confirm: () => void;
}

/** The question before deleting the Smart List ('delete') or clearing completed reminders (the months to keep). */
export const confirmWords = (choice: SmartConfirmProps['choice']) => ({
  destructive: choice === 'delete' ? 'Delete Smart List' : 'Clear Completed',
  message: choice === 'delete'
    ? 'Your reminders will stay in their lists.'
    : 'Permanently delete completed reminders in writable lists · ' + clearAgeLabel(Number(choice)),
});

export interface SmartEditorProps {
  services: HomeServices;
  item?: SmartListDefinition;
  close: () => void;
  saved: (s: SmartListDefinition) => void;
}
