import type { Sort } from './listLogic';
import type { Panel } from './panelProps';

export const sorts = { manual: 'Manual', due: 'Due Date', created: 'Creation Date', title: 'Title' } as const;
/** What multi-select does with the selected reminders. */
export const buttons = [
  ['complete', 'Complete', 'checkmark.circle'],
  ['move', 'Move to List', 'folder'],
  ['date', 'Date', 'calendar'],
  ['tag', 'Tag', 'number'],
  ['delete', 'Delete', 'trash'],
] as const;

export interface ListToolbarProps {
  sort: Sort;
  showCompleted: boolean;
  preferences: (sort: Sort, show: boolean) => void;
  onRefresh: () => void;
  /** Opens the bottom search field for this list. */
  onSearch: () => void;
  locked: boolean;
  readOnly: boolean;
  selected?: number;
  select: (active: boolean) => void;
  all: () => void;
  open: (panel: Panel) => void;
  complete: () => void;
}
