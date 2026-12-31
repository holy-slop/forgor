/** A task list: a CalDAV calendar whose supported components include VTODO. */
export interface TaskListInfo {
  url: string;
  /**
   * What the UI shows: the server's display name, or the URL's last segment when the server has
   * none. Never use it to decide what a script may write to; use `serverDisplayName`.
   */
  displayName: string;
  /** The DAV displayname exactly as the server sent it; undefined when it is missing or blank. */
  serverDisplayName?: string;
  readOnly: boolean;
  /** SF Symbol name. */
  icon?: string;
  order?: number;
  /** #RRGGBB */
  color?: string;
  ctag?: string;
  /** What the calendar may hold as the server lists it (`VTODO`, `VEVENT`, …); absent when unknown. */
  components?: string[];
  /** Someone else's, shared with the user: a DELETE only removes their share. Absent when it is theirs, or not told. */
  shared?: true;
}

/** The task-list operations the lists adapter sends; mutations return the resulting list metadata, except deletion. */
export interface ListCollections {
  listTaskLists(): Promise<TaskListInfo[]>;
  /**
   * Creates a list in the calendar home. With `slug` it is made exactly there (a taken slug
   * rejects with HTTP 405 or 409), otherwise at a fresh one. Without `input.order` it goes last.
   */
  createList(input: Pick<TaskListInfo, 'displayName' | 'color' | 'icon' | 'order'>, slug?: string): Promise<TaskListInfo>;
  updateList(url: string, patch: Partial<Pick<TaskListInfo, 'displayName' | 'color' | 'icon' | 'order'>>): Promise<TaskListInfo>;
  deleteList(url: string): Promise<void>;
  /** The calendar holds something other than reminders now (an event, a journal entry), which deleting it would delete too. */
  holdsOther(url: string): Promise<boolean>;
}
