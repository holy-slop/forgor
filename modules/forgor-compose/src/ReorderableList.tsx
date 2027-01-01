import { createViewModifierEventListener, type ModifierConfig } from '@expo/ui/jetpack-compose/modifiers';
import { requireNativeView } from 'expo';
import {
  memo, useImperativeHandle, useRef, useState, type ComponentType, type ReactElement, type ReactNode, type Ref,
} from 'react';
import { Dimensions } from 'react-native';

export interface ReorderableListHandle {
  /** Scrolls until the row is in view and mounted, and does nothing if it already is. */
  scrollToKey(key: string): Promise<void>;
}

export interface ReorderableListProps<T> {
  data: readonly T[];
  keyExtractor(item: T): string;
  renderItem(item: T): ReactElement;
  /** Rows of one section are neighbours and move only within it. `undefined`: the row never moves. */
  sectionOf?(item: T): string | undefined;
  isDraggable?(item: T): boolean;
  /**
   * In a `DragArea`, which then does the dragging instead of `onMove`: the collection a row is in and how deep it is
   * nested. A `zone` stands for its whole collection and can't be dragged: the `title` above it, or the `placeholder`
   * it shows while it is empty. `undefined`: the row takes no part.
   */
  dropPlaceOf?(item: T): { collection: string; depth?: number; zone?: 'title' | 'placeholder' } | undefined;
  /**
   * Flat indexes into `data` as last rendered, so take the rows from there and not from newer state;
   * `to` is the gap before removal, as in SwiftUI. Absent: no dragging.
   * Update `data` before returning: otherwise the move counts as refused and the row snaps back.
   */
  onMove?(from: number, to: number): void;
  /** Mounted wherever they are. */
  keepMounted?: readonly string[];
  /**
   * The row being edited; mounted wherever it is. When this names another row, that row takes over the
   * React elements and native views of the one before, so a `TitleField` in it keeps the focus and the
   * keyboard. Render both rows alike, and key nothing around the field by the row.
   */
  editing?: string;
  /** The height in dp a row is assumed to have until it has been measured. */
  estimatedItemSize: number;
  onFirstRowVisibleChange?(visible: boolean): void;
  /** The user has started to scroll, with a finger or with TalkBack. */
  onUserScroll?(): void;
  contentPadding?: { top?: number; bottom?: number };
  modifiers?: ModifierConfig[];
  ref?: Ref<ReorderableListHandle>;
}

/** Rows mounted beyond each end of the visible ones. */
const OVERSCAN = 10;

/** The React key of the row being edited, whichever it is. */
const EDITED = '\0edited';

type NativeEvent<T> = (event: { nativeEvent: T }) => void;

interface Move {
  /** Higher for every move. */
  id: number;
  key: string;
  from: number;
  to: number;
  /** The rows on either side of the gap `to`; null: an end of the list. */
  before: string | null;
  after: string | null;
}

interface NativeListProps {
  itemKeys: readonly string[];
  /** One per row; null: the row never moves. */
  sections: (string | null)[];
  draggable: boolean[];
  /** One per row in a `DragArea`, otherwise empty. */
  collections: (string | null)[];
  depths: number[];
  zones: (string | null)[];
  /** The id of the last move that was answered: until then the native view shows the dropped order. */
  revision: number;
  /** Rows that stay composed when they scroll out of view. */
  keepMounted: readonly string[];
  editing: string | null;
  estimatedItemSize: number;
  contentPadding: { top: number; bottom: number };
  modifiers?: ModifierConfig[];
  /** The visible rows, and the row being dragged, which stays mounted. */
  onWindowChange: NativeEvent<{ first: number; last: number; dragged: string | null }>;
  onMoveRow: NativeEvent<Move>;
  onFirstRowVisibleChange: NativeEvent<{ visible: boolean }>;
  onUserScroll: NativeEvent<object>;
  ref: Ref<ReorderableListHandle>;
  children: ReactNode;
}

const NativeList: ComponentType<NativeListProps> = requireNativeView('ForgorCompose', 'ReorderableListView');
const NativeRow: ComponentType<{ itemKey: string; children: ReactElement }> =
  requireNativeView('ForgorCompose', 'ReorderableRowView');

// Scrolling renders the list again for every row that comes into view; the others skip it here.
const Row = memo(function Row<T>({ itemKey, item, renderItem }: {
  itemKey: string; item: T; renderItem: (item: T) => ReactElement;
}) {
  return <NativeRow itemKey={itemKey}>{renderItem(item)}</NativeRow>;
}) as <T>(props: { itemKey: string; item: T; renderItem: (item: T) => ReactElement }) => ReactElement;

interface Shown { keys: readonly string[]; first: number; last: number; dragged: string | null }

/** The same rows after the data changed, so that the ones on screen stay mounted until native reports. */
function follow(shown: Shown, keys: readonly string[]): Shown {
  const indexes = new Map(keys.map((key, index) => [key, index]));
  if (indexes.size !== keys.length) throw new Error('ReorderableList: every row needs a unique key');
  let shift = 0;
  for (let index = shown.first; index <= shown.last && index < shown.keys.length; index++) {
    const now = indexes.get(shown.keys[index]);
    if (now === undefined) continue;
    shift = now - index;
    break;
  }
  return { ...shown, keys, first: shown.first + shift, last: shown.last + shift };
}

const sameKeys = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((key, index) => key === b[index]);

/**
 * A lazy column whose rows can be dragged within their section and scrolled to. Only the rows near the
 * visible ones are mounted; the others keep their last height. Must be inside a Compose `Host`.
 */
export function ReorderableList<T>({
  data, keyExtractor, renderItem, sectionOf, isDraggable, dropPlaceOf, onMove, keepMounted = [], editing, estimatedItemSize,
  onFirstRowVisibleChange, onUserScroll, contentPadding, modifiers, ref,
}: ReorderableListProps<T>) {
  const native = useRef<ReorderableListHandle>(null);
  useImperativeHandle(ref, () => ({
    scrollToKey: async key => { await native.current?.scrollToKey(key); },
  }), []);
  const [revision, setRevision] = useState(0);
  const [shown, setShown] = useState<Shown>(() => ({
    keys: [], dragged: null, first: 0, last: Math.ceil(Dimensions.get('window').height / estimatedItemSize),
  }));

  const latestKeys = data.map(keyExtractor);
  let current = shown;
  if (!sameKeys(shown.keys, latestKeys)) {
    current = follow(shown, latestKeys);
    setShown(current);
  }
  const { keys, first, last, dragged } = current;

  const sections = data.map(item => sectionOf ? sectionOf(item) ?? null : '');
  const canMove = data.map((item, index) =>
    onMove !== undefined && sections[index] !== null && (isDraggable?.(item) ?? true));

  const places = dropPlaceOf ? data.map(dropPlaceOf) : [];

  const always = new Set(keepMounted);
  if (dragged) always.add(dragged);
  if (editing !== undefined) always.add(editing);
  const rows = data.flatMap((item, index) => {
    const key = keys[index];
    const mounted = (index >= first - OVERSCAN && index <= last + OVERSCAN) || always.has(key);
    return mounted ? [<Row key={key === editing ? EDITED : key} itemKey={key} item={item} renderItem={renderItem} />] : [];
  });

  /** The native view may have shown older data: the row and its gap must still be where it says. */
  const isValid = ({ key, from, to, before, after }: Move) => {
    if (keys[from] !== key || sections[from] === null) return false;
    if ((keys[to - 1] ?? null) !== before || (keys[to] ?? null) !== after) return false;
    return sections.slice(Math.min(from, to), Math.max(from + 1, to)).every(section => section === sections[from]);
  };

  return (
    <NativeList
      ref={native}
      itemKeys={keys}
      sections={sections}
      draggable={canMove}
      collections={places.map(place => place?.collection ?? null)}
      depths={places.map(place => place?.depth ?? 0)}
      zones={places.map(place => place?.zone ?? null)}
      revision={revision}
      keepMounted={keepMounted}
      editing={editing !== undefined && keys.includes(editing) ? editing : null}
      estimatedItemSize={estimatedItemSize}
      contentPadding={{ top: contentPadding?.top ?? 0, bottom: contentPadding?.bottom ?? 0 }}
      modifiers={modifiers}
      {...(modifiers && createViewModifierEventListener(modifiers))}
      onWindowChange={({ nativeEvent: { first, last, dragged } }) => {
        setShown(previous => previous.first === first && previous.last === last && previous.dragged === dragged
          ? previous : { ...previous, first, last, dragged });
      }}
      onMoveRow={({ nativeEvent: move }) => {
        try {
          if (isValid(move)) onMove?.(move.from, move.to);
        } finally {
          // Together with the new order, which would otherwise look like somebody else's change.
          setRevision(move.id);
        }
      }}
      onFirstRowVisibleChange={({ nativeEvent: { visible } }) => onFirstRowVisibleChange?.(visible)}
      onUserScroll={() => onUserScroll?.()}>
      {rows}
    </NativeList>
  );
}
