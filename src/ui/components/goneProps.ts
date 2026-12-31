export interface GoneNoticeProps {
  what: 'list' | 'board';
  /** It isn't back yet. */
  gone: boolean;
  /** The title that was being typed when it was deleted. */
  typed?: string;
}
