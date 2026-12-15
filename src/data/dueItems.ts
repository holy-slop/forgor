/** `due` uses the task model's due format (YYYY-MM-DD or a UTC instant). A null completion time means open. */
export interface DueItem {
  kind: 'deckCard';
  boardId: number;
  boardTitle: string;
  cardId: number;
  stackId: number;
  title: string;
  due: string;
  done: string | null;
}

export interface DueItemsSource {
  listDueItems(): Promise<DueItem[]>;
}
