import { HStack, VStack } from '@expo/ui/swift-ui';
import { frame, padding, tint } from '@expo/ui/swift-ui/modifiers';
import { type ReactElement, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { DeckBoardController, DeckCard, DeckStack } from '../../data/deck';
import { useEditingActivity } from '../../ui/editingActivity';
import { createRetirement, RETIRE_FALLBACK_MS } from '../../ui/fieldRetirement';
import { rowChrome } from '../../ui/theme';
import { EditableTitle } from '../tasks/EditableTitle';
import { InfoButton } from '../tasks/TaskRowControls';
import type { NativeField } from '../tasks/useKeyboardHandoff';
import { entryRows, entryStillVisible, insertCard, rowLeading, runLeading, type Field } from './board';
import { CardLines } from './CardLines';
import { LeadingControl, LeadingMark } from './RowLeading';

/** Saves a field's text; an unchanged title (ignoring outer spaces) is never written. */
function save(controller: DeckBoardController, stack: number, field: Field, text: string) {
  if (field.card === undefined) return insertCard(controller, stack, field.index, text);
  if (text !== field.initial.trim()) {
    const card = controller.card(field.card);
    if (!card) controller.recoverTitle(text);
    else if (card.title.trim() !== text) controller.updateCard(field.card, { title: text });
  }
  return field.card;
}

/**
 * One title editor of the board. `stack` is its column. `key` is its row key, fixed when the field
 * starts: the card's id for a title tapped in place (the card's row stays and only its content
 * changes), the field UID for a new card (kept while the new card's server id arrives).
 */
export interface EntryField extends Field { stack: number; key: string }

/** A column's rows while an entry may be open: cards, and editors in place of (or between) them. */
export type EntryRow = DeckCard | EntryField;

export const rowKey = (row: EntryRow) => 'id' in row ? String(row.id) : row.key;

/**
 * Keyboard entry on a board: a new card at the end of a column (the + bubble), or a card's title
 * edited in place (a tap on it), then Reminders' flow from row to row. Every editor is an
 * `EditableTitle`. On Return, Backspace or a tap on another title (in any column) the old field
 * stays mounted ("retiring") until the new one reports focus, so UIKit hands first responder over
 * directly and the keyboard never dips; 800 ms is the fallback. The state lives with the screen, so
 * every column keeps rendering the same row list: an editor is a row of it, not a list of its own.
 */
export function useCardEntry(controller: DeckBoardController, options: {
  accent: string;
  /** The active field reported focus (the board closes its search then). */
  onActiveFocus?: () => void;
  /** The (i) of an edited card: its details (the entry has ended and saved first). */
  onInfo?: (card: number) => void;
}) {
  const { accent } = options;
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
    const draftAt = (stack: number, index: number, initial = ''): EntryField => {
      const id = uid();
      return { uid: id, key: id, stack, index, initial };
    };
    const fieldFor = (card: DeckCard): EntryField => ({
      uid: uid(), key: String(card.id), stack: card.stackId, card: card.id, initial: card.title,
      index: controller.cardsOf(card.stackId).findIndex(c => c.id === card.id),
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
      const missing = !entryStillVisible(controller, current.stack, current);
      if (!missing && !text) return;
      if (missing) displaced.current = text;
      finished.current = true;
      if (current.card === undefined && current.initial) controller.clearRecoveredTitle();
      if (text) save(controller, current.stack, current, text);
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
      if (current.card === undefined && current.initial) controller.clearRecoveredTitle();
      return text ? save(controller, current.stack, current, text) : current.card;
    };
    const api = {
      saveOnDismiss,
      end,
      close,
      /** The + bubble: a new card at the end of `stack`. */
      start(stack: number) {
        close();
        begin(draftAt(stack, controller.cardsOf(stack).length, controller.getSnapshot().recoveredTitle ?? ''));
      },
      /** A tap on a card's title, in any column: edit it in place, handing the keyboard over. */
      edit(card: DeckCard) {
        const current = active.current;
        if (current && !finished.current && entryStillVisible(controller, current.stack, current)) {
          const saved = commit(current);
          handoff({ ...current, card: saved }, fieldFor(card));
          return;
        }
        close();
        begin(fieldFor(card));
      },
      finish(id: string, value: string, again: boolean) {
        const current = active.current;
        if (!current || id !== current.uid) return;
        const text = value.trim();
        // Native blur can deliver a newer value even after refresh unmounted the field.
        if (displaced.current !== null) {
          if (text && text !== displaced.current) save(controller, current.stack, current, text);
          displaced.current = text;
          return;
        }
        if (finished.current) return;
        if (!entryStillVisible(controller, current.stack, current)) {
          // Blur can also race ahead of the effect with an empty or reset native field.
          if (text && text !== current.initial) drafts.set(id, text);
          close();
          return;
        }
        drafts.delete(id);
        if (current.card === undefined && current.initial) controller.clearRecoveredTitle();
        if (text) {
          const card = save(controller, current.stack, current, text);
          if (again) {
            const index = controller.cardsOf(current.stack).findIndex(c => c.id === controller.resolveId(card));
            handoff({ ...current, card }, draftAt(current.stack, index + 1));
            return;
          }
        }
        end();
      },
      backspace(id: string) {
        const current = active.current;
        if (!current || finished.current || current.uid !== id) return;
        drafts.delete(id);
        const cards = controller.cardsOf(current.stack);
        const index = current.card === undefined ? Math.min(current.index, cards.length)
          : cards.findIndex(c => c.id === controller.resolveId(current.card!));
        if (index > 0) {
          if (current.card === undefined && current.initial) controller.clearRecoveredTitle();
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
      info(card: number) {
        close();
        callbacks.current.onInfo?.(card);
      },
    };
    return api;
  }, [controller, drafts, fields]);

  useEffect(() => {
    if (!retiring) return;
    deadlines.retire(retiring.uid, () => {
      retiringRef.current = undefined;
      setRetiring(undefined);
    });
    return () => deadlines.cancel(retiring.uid);
  }, [retiring, deadlines]);

  // The field's card left its column (refresh, another device): save or keep the text, end.
  const visible = !field || entryStillVisible(controller, field.stack, field);
  useEffect(() => {
    if (visible || finished.current || active.current !== field) return;
    ops.close();
  }, [visible, field, ops]);

  // Leaving the board ends editing: the typed text is saved, a blank new card discarded.
  useEffect(() => ops.saveOnDismiss, [ops]);

  return useMemo(() => {
    const inStack = (stackId: number, f?: EntryField) => f && controller.resolveId(f.stack) === stackId ? f : undefined;
    return {
      /** The field being edited, if any. */
      active: field,
      start: ops.start,
      edit: ops.edit,
      /** Ends the entry (Back, another view or sheet): the typed text is saved, a blank one dropped. */
      close: ops.close,
      /** The rows of a column: its cards, with the editors in place of (or between) them. */
      rows(stack: DeckStack): readonly EntryRow[] {
        const mine = inStack(stack.id, field);
        let old = inStack(stack.id, retiring);
        if (!mine && !old) return stack.cards;
        // An editor of the same card as the active field gives way to it.
        if (old?.card !== undefined && mine?.card !== undefined
          && controller.resolveId(old.card) === controller.resolveId(mine.card)) old = undefined;
        return entryRows(controller, stack.cards, old, mine);
      },
      /**
       * A column's section key: the id the column had when an editor in it (active or retiring)
       * started, so a temporary column id resolving mid-edit does not remount the editor.
       */
      sectionKey(stackId: number) {
        const owner = [field, retiring].find(f => f && controller.resolveId(f.stack) === stackId);
        return owner ? owner.stack : stackId;
      },
      /** New-card rows shown (in one column, or all): part of the Lists' animated row count. */
      draftRows(stackId?: number) {
        return [field, retiring].filter(f => f && f.card === undefined
          && (stackId === undefined || controller.resolveId(f.stack) === stackId)).length;
      },
      /**
       * An editor row: `CardRow`'s metrics, the same element tree for a new and a saved card. Its
       * leading control is the one the card's row has (a new card's, not yet a button), so nothing
       * moves when the row is saved.
       */
      editor(item: EntryField, stack: DeckStack, view: 'list' | 'columns' = 'list'): ReactElement {
        const saved = item.card === undefined ? undefined : controller.card(item.card);
        const { stacks } = controller.getSnapshot();
        const leading = rowLeading(stacks, stack.id, !!saved?.done, view);
        return (
          <HStack alignment="firstTextBaseline" spacing={12} modifiers={[...rowChrome(10), padding({ vertical: 2 }), tint(accent)]}>
            {saved ? (
              <LeadingControl id={saved.id} title={saved.title} leading={leading} columns={stacks} accent={accent}
                onPress={() => {
                  // A move takes the card out of this column: end the entry (saving its text) first.
                  if (leading.action.kind === 'move') ops.close();
                  runLeading(controller, saved.id, leading.action);
                }} />
            ) : <LeadingMark leading={leading} accent={accent} />}
            <VStack alignment="leading" spacing={2} modifiers={[frame({ maxWidth: Infinity, alignment: 'leading' })]}>
              <EditableTitle key={item.uid} uid={item.uid} initialTitle={drafts.get(item.uid) ?? item.initial} drafts={drafts}
                registerField={ops.registerField}
                label={item.card === undefined ? 'New card title in ' + stack.title : 'Edit card title in ' + stack.title}
                onSubmitTitle={(id, value) => ops.finish(id, value, true)}
                onBlurTitle={ops.blur}
                onFocusTitle={ops.focus}
                onBackspaceEmpty={ops.backspace} />
              {saved ? <CardLines card={saved} /> : null}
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
    };
  }, [field, retiring, ops, controller, drafts, accent]);
}

export type CardEntry = ReturnType<typeof useCardEntry>;
