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
}

/** Collection mutations return the resulting list metadata, except deletion. */
export interface ListCollections {
  listTaskLists(): Promise<TaskListInfo[]>;
  createList(input: Pick<TaskListInfo, 'displayName' | 'color' | 'icon'>): Promise<TaskListInfo>;
  updateList(url: string, patch: Partial<Pick<TaskListInfo, 'displayName' | 'color' | 'icon' | 'order'>>): Promise<TaskListInfo>;
  deleteList(url: string): Promise<void>;
}
