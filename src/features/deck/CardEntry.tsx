import { HStack, VStack } from '@expo/ui/swift-ui';
import { frame, padding, tint } from '@expo/ui/swift-ui/modifiers';
import { type ReactElement, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { BoardSession, ColumnView } from '../../data/store/boardSession';
import type { Card, Label } from '../../model';
import { useEditingActivity } from '../../ui/editingActivity';
import { createRetirement, RETIRE_FALLBACK_MS } from '../../ui/fieldRetirement';
import { rowChrome } from '../../ui/theme';
import { EditableTitle } from '../tasks/EditableTitle';
import { InfoButton } from '../tasks/TaskRowControls';
import type { EditedRow, NativeField } from '../tasks/handoffTypes';
import { entryRows, entryStillVisible, insertCard, rowLeading, runLeading, type Field } from './board';
import { CardLines } from './CardLines';
import { LeadingControl, LeadingMark } from './RowLeading';

const hasColumn = (session: BoardSession, id: string) => session.getSnapshot().columns.some(column => column.id === id);

/** Saves a field's text; an unchanged title (ignoring outer spaces) is never written. */
function save(session: BoardSession, column: string, field: Field, text: string): string | undefined {
  if (field.card === undefined) {
    const id = insertCard(session, column, field.index, text);
    // The column has gone, or the whole board.
    if (!id && !hasColumn(session, column)) session.recoverTitle(text);
    return id || undefined;
  }
  if (text !== field.initial.trim()) {
    const card = session.card(field.card);
    if (!card) session.recoverTitle(text);
    else if (card.title.trim() !== text) session.updateCard(field.card, { title: text });
  }
  return field.card;
}

/**
 * One title editor of the board, in column `column`. `key` is its row key, fixed when the field
 * starts: the card's id for a title tapped in place (the card's row stays and only its content
 * changes), the field UID for a new card (kept when the new card is saved under its own id).
 */
export interface EntryField extends Field { column: string; key: string }

/** A column's rows while an entry may be open: cards, and editors in place of (or between) them. */
export type EntryRow = Card | EntryField;

export const rowKey = (row: EntryRow) => 'id' in row ? row.id : row.key;

/**
 * Keyboard entry on a board: a new card at the end of a column (the + bubble), or a card's title
 * edited in place (a tap on it), then Reminders' flow from row to row. Every editor is an
 * `EditableTitle`. On Return, Backspace or a tap on another title (in any column) the old field
 * stays mounted ("retiring") until the new one reports focus, so UIKit hands first responder over
 * directly and the keyboard never dips; 800 ms is the fallback. The state lives with the screen, so
 * every column keeps rendering the same row list: an editor is a row of it, not a list of its own.
 */
export function useCardEntry(session: BoardSession, options: {
  accent: string;
  /** The board's labels, for the edited card's pills. */
  labels: readonly Label[];
  /** The active field reported focus (the board closes its search then). */
  onActiveFocus?: () => void;
  /** The (i) of an edited card: its details (the entry has ended and saved first). */
  onInfo?: (card: string) => void;
  /** Backspace in a card's emptied title: asks whether to delete it. */
  onDelete?: (card: string) => void;
}) {
  const { accent, labels } = options;
  const [drafts] = useState(() => new Map<string, string>());
  // The mounted native field per UID (`EditableTitle` registers it), to tell a stale blur apart.
  const [fields] = useState(() => new Map<string, NativeField>());
  const [deadlines] = useState(() => createRetirement({ fallbackMs: RETIRE_FALLBACK_MS }));
  useEffect(() => () => deadlines.dispose(), [deadlines]);
  const [field, setField] = useState<EntryField>();
  const [retiring, setRetiring] = useState<EntryField>();
  // A card title is being entered: the conflict editor doesn't open over it.
  useEditingActivity(!!field);
  // The last field stays here after the entry ends: a late blur still finds it.
  const active = useRef<EntryField | undefined>(undefined);
  const retiringRef = useRef<EntryField | undefined>(undefined);
  const focused = useRef<string | undefined>(undefined);
  const finished = useRef(true);
  const displaced = useRef<string | null>(null);
  const sequence = useRef(0);
  const callbacks = useRef(options);
  useLayoutEffect(() => {
    callbacks.current = options;
  });

  const ops = useMemo(() => {
    const uid = () => 'deck-' + sequence.current++;
    const draftAt = (column: string, index: number, initial = ''): EntryField => {
      const id = uid();
      return { uid: id, key: id, column, index, initial };
    };
    const fieldFor = (card: Card): EntryField => ({
      uid: uid(), key: card.id, column: card.columnId, card: card.id, initial: card.title,
      index: session.cardsOf(card.columnId).findIndex(c => c.id === card.id),
    });
    const retire = (next: EntryField | undefined) => {
      retiringRef.current = next;
      setRetiring(next);
    };
    const end = () => {
      finished.current = true;
      setField(undefined);
      retire(undefined);
    };
    const begin = (next: EntryField) => {
      finished.current = false;
      displaced.current = null;
      active.current = next;
      setField(next);
    };
    const saveOnDismiss = () => {
      const current = active.current;
      if (!current || finished.current) return;
      const text = drafts.get(current.uid)?.trim() ?? '';
      const missing = !entryStillVisible(session, current.column, current);
      if (!missing && !text) return;
      if (missing) displaced.current = text;
      finished.current = true;
      if (current.card === undefined && current.initial) session.clearRecoveredTitle();
      if (text) save(session, current.column, current, text);
    };
    const close = () => {
      saveOnDismiss();
      end();
    };
    const handoff = (previous: EntryField, next: EntryField) => {
      // Two quick hand-offs: the field that still has the keyboard keeps retiring (the one in
      // between never got focus), so first responder still moves directly.
      const old = retiringRef.current;
      const keep = old && focused.current === old.uid && focused.current !== previous.uid;
      // A copy restarts its 800 ms fallback from this tap.
      retire(keep ? { ...old } : previous);
      active.current = next;
      setField(next);
    };
    /** Saves the active field's text; returns its card (if any). */
    const commit = (current: EntryField) => {
      const text = (drafts.get(current.uid) ?? current.initial).trim();
      drafts.delete(current.uid);
      if (current.card === undefined && current.initial) session.clearRecoveredTitle();
      return text ? save(session, current.column, current, text) : current.card;
    };
    const api = {
      saveOnDismiss,
      end,
      close,
      /** The + bubble: a new card at the end of `column`. */
      start(column: string) {
        close();
        begin(draftAt(column, session.cardsOf(column).length, session.getSnapshot().recoveredTitle ?? ''));
      },
      /** A tap on a card's title, in any column: edit it in place, handing the keyboard over. */
      edit(card: Card) {
        const current = active.current;
        if (current && !finished.current && entryStillVisible(session, current.column, current)) {
          const saved = commit(current);
          handoff({ ...current, card: saved }, fieldFor(card));
          return;
        }
        close();
        begin(fieldFor(card));
      },
      /** Saves the title and ends the entry; with `again` (Return) it goes on in a new row, the answer. */
      finish(id: string, value: string, again: boolean): EditedRow | undefined {
        const current = active.current;
        if (!current || id !== current.uid) return;
        const text = value.trim();
        // Native blur can deliver a newer value even after refresh unmounted the field.
        if (displaced.current !== null) {
          if (text && text !== displaced.current) save(session, current.column, current, text);
          displaced.current = text;
          return;
        }
        if (finished.current) return;
        if (!entryStillVisible(session, current.column, current)) {
          // Blur can also race ahead of the effect with an empty or reset native field.
          if (text && text !== current.initial) drafts.set(id, text);
          close();
          return;
        }
        drafts.delete(id);
        if (current.card === undefined && current.initial) session.clearRecoveredTitle();
        if (text) {
          const card = save(session, current.column, current, text);
          if (again && card !== undefined) {
            const index = session.cardsOf(current.column).findIndex(c => c.id === card);
            const next = draftAt(current.column, index + 1);
            handoff({ ...current, card }, next);
            return { uid: next.uid, title: '' };
          }
        }
        end();
      },
      backspace(id: string, _to?: string, isHeld?: boolean): EditedRow | undefined {
        const current = active.current;
        if (!current || finished.current || current.uid !== id) return;
        const card = current.card === undefined ? undefined : session.card(current.card);
        if (card) {
          if (isHeld) return { uid: id, title: '' };
          // The title comes back, and the question is the swipe's.
          drafts.delete(id);
          close();
          callbacks.current.onDelete?.(card.id);
          return;
        }
        drafts.delete(id);
        const cards = session.cardsOf(current.column);
        const index = current.card === undefined ? Math.min(current.index, cards.length)
          : cards.findIndex(c => c.id === current.card);
        if (index > 0) {
          if (current.card === undefined && current.initial) session.clearRecoveredTitle();
          handoff(current, fieldFor(cards[index - 1]));
        } else api.finish(id, '', false);
      },
      registerField(id: string, native: NativeField | null, detached?: NativeField) {
        if (native) fields.set(id, native);
        else if (detached && fields.get(id) === detached) fields.delete(id);
      },
      focus(id: string, native?: NativeField) {
        // A stale field instance (remounted since) does not speak for the row.
        if (native && fields.get(id) !== native) return;
        focused.current = id;
        if (finished.current || id !== active.current?.uid) return;
        retire(undefined);
        callbacks.current.onActiveFocus?.();
      },
      blur(id: string, value: string, native?: NativeField) {
        // Like the task list's `blurTitle`: a field that is no longer the mounted one (its row was
        // remounted) must not end the live edit. Its text is kept for the mounted field.
        if (native && fields.get(id) !== native && !finished.current && id === active.current?.uid) {
          if (value.trim()) drafts.set(id, value);
          return;
        }
        if (focused.current === id) focused.current = undefined;
        api.finish(id, value, false);
      },
      /** The (i): keep what was typed, end the entry and open the card's details. */
      info(card: string) {
        close();
        callbacks.current.onInfo?.(card);
      },
    };
    return api;
  }, [session, drafts, fields]);

  useEffect(() => {
    if (!retiring) return;
    deadlines.retire(retiring.uid, () => {
      retiringRef.current = undefined;
      setRetiring(undefined);
    });
    return () => deadlines.cancel(retiring.uid);
  }, [retiring, deadlines]);

  // The field's card left its column (refresh, another device): save or keep the text, end.
  const visible = !field || (hasColumn(session, field.column) && entryStillVisible(session, field.column, field));
  useEffect(() => {
    if (visible || finished.current || active.current !== field) return;
    ops.close();
  }, [visible, field, ops]);

  // Leaving the board ends editing: the typed text is saved, a blank new card discarded.
  useEffect(() => ops.saveOnDismiss, [ops]);

  // What doesn't change with the fields (`sameEntryFor` compares it by `editor`).
  const rendering = useMemo(() => ({
    start: ops.start,
    edit: ops.edit,
    /** Ends the entry (Back, another view or sheet): the typed text is saved, a blank one dropped. */
    close: ops.close,
    /**
     * An editor row: `CardRow`'s metrics, the same element tree for a new and a saved card. Its
     * leading control is the one the card's row has (a new card's, not yet a button), so nothing
     * moves when the row is saved.
     */
    editor(item: EntryField, column: ColumnView, view: 'list' | 'columns' = 'list'): ReactElement {
      const saved = item.card === undefined ? undefined : session.card(item.card);
      const { columns } = session.getSnapshot();
      const leading = rowLeading(columns, column.id, !!saved?.done, view);
      return (
        <HStack alignment="firstTextBaseline" spacing={12} modifiers={[...rowChrome(10), padding({ vertical: 2 }), tint(accent)]}>
          {saved ? (
            <LeadingControl id={saved.id} title={saved.title} leading={leading} columns={columns} accent={accent}
              onPress={() => {
                // A move takes the card out of this column: end the entry (saving its text) first.
                if (leading.action.kind === 'move') ops.close();
                runLeading(session, saved.id, leading.action);
              }} />
          ) : <LeadingMark leading={leading} accent={accent} />}
          <VStack alignment="leading" spacing={2} modifiers={[frame({ maxWidth: Infinity, alignment: 'leading' })]}>
            <EditableTitle key={item.uid} uid={item.uid} initialTitle={drafts.get(item.uid) ?? item.initial} drafts={drafts}
              registerField={ops.registerField}
              label={item.card === undefined ? 'New card title in ' + column.title : 'Edit card title in ' + column.title}
              onSubmitTitle={(id, value) => ops.finish(id, value, true)}
              onBlurTitle={ops.blur}
              onFocusTitle={ops.focus}
              onBackspaceEmpty={ops.backspace} />
            {saved ? <CardLines card={saved} labels={labels} session={session} /> : null}
          </VStack>
          {/* Like a task row being edited: its (i) opens the details, at the trailing edge. There is
              no Done button: editing ends as on a task list, with Return on an empty row, a tap
              elsewhere or a scroll (each blurs the field, which saves). */}
          {saved ? (
            <InfoButton uid={`card-${saved.id}`} testID={`card-info-${saved.id}`} title={saved.title} color={accent}
              onPress={() => ops.info(saved.id)} />
          ) : null}
        </HStack>
      );
    },
  }), [ops, session, drafts, accent, labels]);

  return useMemo(() => ({
    ...rendering,
    /** The field being edited, if any. */
    active: field,
    /** The field handing the keyboard over to `active`, if any. */
    retiring,
    /** The rows of a column: its cards, with the editors in place of (or between) them. */
    rows(column: ColumnView): readonly EntryRow[] {
      const mine = inColumn(column.id, field);
      let old = inColumn(column.id, retiring);
      if (!mine && !old) return column.cards;
      // An editor of the same card as the active field gives way to it.
      if (old?.card !== undefined && old.card === mine?.card) old = undefined;
      return entryRows(column.cards, old, mine);
    },
    /** New-card rows shown (in one column, or all): part of the Lists' animated row count. */
    draftRows(columnId?: string) {
      return [field, retiring].filter(f => f && f.card === undefined
        && (columnId === undefined || f.column === columnId)).length;
    },
  }), [rendering, field, retiring]);
}

const inColumn = (columnId: string, f?: EntryField) => f && f.column === columnId ? f : undefined;

/**
 * The entry looks the same to column `columnId` in `a` and `b`: the same editors there and the
 * same rendering. A column whose cards are unchanged as well needn't render again (`Cards`): typing
 * cards into one column of a large board then renders that column alone.
 */
export function sameEntryFor(a: CardEntry, b: CardEntry, columnId: string): boolean {
  return a.editor === b.editor && inColumn(columnId, a.active) === inColumn(columnId, b.active)
    && inColumn(columnId, a.retiring) === inColumn(columnId, b.retiring);
}

export type CardEntry = ReturnType<typeof useCardEntry>;
