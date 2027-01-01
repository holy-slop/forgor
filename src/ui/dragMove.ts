/** A drop, or Move Up / Move Down. `before` is absent at the end, `parent` at the top level. */
export interface DragMove {
  id: string;
  /** The list or a column. */
  collection: string;
  before?: string;
  parent?: string;
}
