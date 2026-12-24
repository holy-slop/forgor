import { mergeText, type FieldConflict } from '../../model';
import { ResolutionRefused, type Conflict, type ConflictOption, type Resolution } from '../sync/conflicts';
import { cardFields } from './merge';
import { nextOrder } from './order';
import { labelDelta, type DeckOp, type NewDeckOp, type OpHold } from './ops';
import type { BoardState, Commit } from './transforms';
import type { DeckCard } from './types';

/**
 * Deck conflicts (spec "Deck: one serializable queue", catalogue #32-#47): what the executor
 * reports when an op can't go on by itself (`OpConflict`), the named choices, the live "mine" side
 * of a held edit (decision 12) and how a resolution changes the queue (`planResolution`). The
 * board controller records the conflicts and applies the plans; `holds.ts` says which ops wait.
 */

const option = (id: string, label: string): ConflictOption => ({ id, label });

/** #40: edited here, deleted in the cloud. Restore makes a new card (spec call 3). */
export const CARD_GONE = [option('restore', 'Restore with My Edits'), option('accept', 'Accept Deletion')];
/** #39: edited here, archived in the cloud. */
export const CARD_ARCHIVED = [option('unarchive', 'Unarchive and Apply'), option('keepArchived', 'Keep Archived')];
/** #40: deleted here, edited in the cloud. */
export const CARD_EDITED = [option('delete', 'Delete Anyway'), option('keep', 'Keep Cloud Version')];
/** #36: a tag assigned here was deleted in the cloud. */
export const LABEL_GONE = [option('recreate', 'Recreate Tag'), option('drop', 'Drop It')];
/** #41: created or moved here into a column the cloud deleted. */
export const COLUMN_GONE = [option('recreate', 'Recreate Column'), option('discard', 'Discard')];
/** #47: the board is gone in the cloud while changes wait here. */
export const BOARD_GONE = [option('discard', 'Discard')];
/** A column or tag renamed here and deleted in the cloud. */
export const RENAMED_GONE = (what: 'Column' | 'Tag') => [option('recreate', `Recreate ${what}`), option('accept', 'Accept Deletion')];
/** #48: the board's rights no longer allow the changes waiting here (their texts are offered to Copy). */
export const RIGHTS_LOST = [option('retry', 'Try Again'), option('discard', 'Discard')];
/** #44, #47: deleted (or archived) here while the cloud added cards. */
export const DELETE_CHANGED = (verb: 'Delete' | 'Archive', keep: 'Column' | 'Board') =>
  [option('delete', `${verb} Anyway`), option('keep', `Keep ${keep}`)];
/** #50: a comment for a card the cloud deleted (its text is offered to Copy). */
export const COMMENT_CARD_GONE = [option('discard', 'Discard')];
/** #49: an own comment edited here and deleted elsewhere. */
export const COMMENT_GONE = [option('post', 'Post as New Comment'), option('discard', 'Discard')];
/** #37: moved to different columns on each side. */
export const MOVE_CLASH = (mine: string, cloud: string) => [option('mine', `Move to ${mine}`), option('cloud', `Keep in ${cloud}`)];

export type ConflictObject = 'card' | 'stack' | 'label' | 'board' | 'comment';

/** What a conflict records besides its owner and id, plus what the op's hold keeps for its resolution. */
export interface ConflictDraft {
  kind: Conflict['kind'];
  /** `id`: the item's id (a comment not posted yet: `new:<opId>`). */
  object: { type: ConflictObject; id: number | string; title: string; where?: string };
  fields?: FieldConflict[];
  options?: ConflictOption[];
  detail?: Conflict['detail'];
  hold?: Omit<OpHold, 'conflict'>;
}

/**
 * What an op wrote before it found its conflict: the op moved past those writes (its base includes
 * them, so a re-run reads them as its own) and how they fold into the confirmed state.
 */
export interface OpProgress {
  op: DeckOp;
  commit: Commit;
}

/**
 * The executor found a conflict: the op waits on it. As a rule it wrote nothing yet; `progress`
 * says what it did write (assigns before a tag found gone, #36).
 */
export class OpConflict extends Error {
  constructor(readonly draft: ConflictDraft, readonly progress?: OpProgress) {
    super(`Deck conflict: ${draft.kind}`);
    this.name = 'OpConflict';
  }
}

/** The key of a conflict's object within its board (card 5 and column 5 are different objects). */
export const objectKey = (type: ConflictObject, id: number | string) => `${type}:${id}`;

/** The card as the op wants it: its base with the op's fields (labels as the op's delta says). */
export function wantedCard(op: Extract<DeckOp, { kind: 'editCard' }>): DeckCard {
  const { labels: _, ...fields } = op.fields;
  const { added, removed } = labelDelta(op);
  const ids = [...op.base.labels.map((l) => l.id).filter((id) => !removed.includes(id)), ...added];
  const labels = ids.map((id) => op.base.labels.find((l) => l.id === id) ?? { id, title: '', color: '' });
  return { ...op.base, ...fields, labels };
}

/** The value of a conflicted field in the op (its "mine" side, read live: decision 12). */
function mineOf(op: DeckOp, field: string): unknown {
  switch (op.kind) {
    case 'editCard':
      return (op.fields as Record<string, unknown>)[field];
    case 'renameStack':
      return field === 'title' ? op.title : undefined;
    case 'editComment':
      return field === 'message' ? op.message : undefined;
    case 'updateLabel':
    case 'updateBoard':
      return (op.patch as Record<string, unknown>)[field];
    default:
      return undefined;
  }
}

/** The conflict's fields with "mine" read from the op as it is now (text hunks recomputed). */
export function liveFields(fields: readonly FieldConflict[], op: DeckOp): FieldConflict[] {
  return fields.map((f) => {
    const mine = mineOf(op, f.field) ?? f.mine;
    if (f.type !== 'text') return { ...f, mine };
    const unit = f.unit ?? 'words';
    return { ...f, mine, hunks: mergeText(String(f.base ?? ''), String(mine ?? ''), String(f.cloud ?? ''), unit).hunks };
  });
}

/**
 * A resolution as a change of the queue (an ordinary local change, spec "Conflict model"):
 * - `op`: the op goes on like this (its hold ended), or undefined: it is dropped with its effect;
 * - `add`: new ops queued at the end (the op waits for the temporary ids they create);
 * - `dropCard`: the card is gone for good, so later ops on it go too;
 * - `remap`: later ops naming the card, column or tag `from` name `to` (a recreated one) instead;
 * - `dropAll`: every op of the board goes (the board is gone);
 * - `refresh`: read the board afterwards (to show the cloud's version again).
 */
export interface ResolutionPlan {
  op?: DeckOp;
  add?: NewDeckOp[];
  dropCard?: number;
  remap?: { from: number; to: number };
  dropAll?: boolean;
  refresh?: boolean;
}

export interface ResolutionContext {
  /** A new temporary id. */
  temp(): number;
  /** The board as shown. */
  view: BoardState;
}

/** The chosen value of each field conflict: mine (live), the cloud's or an edited text. */
function chosen(fields: readonly FieldConflict[], op: DeckOp, choices: Extract<Resolution, { kind: 'fields' }>['choices']) {
  const out: { field: string; value: unknown; cloud: unknown }[] = [];
  for (const f of liveFields(fields, op)) {
    const choice = choices[f.field];
    if (choice === undefined) throw new Error(`No choice for ${f.field}`);
    const value = choice === 'mine' ? f.mine : choice === 'cloud' ? f.cloud : choice.text;
    out.push({ field: f.field, value, cloud: f.cloud });
  }
  return out;
}

/** Fields: each conflicted field takes the choice, and its base becomes the cloud's value seen then. */
function resolveFields(conflict: Conflict, choices: Extract<Resolution, { kind: 'fields' }>['choices'], op: DeckOp): DeckOp {
  const picks = chosen(conflict.fields ?? [], op, choices);
  switch (op.kind) {
    case 'editCard': {
      const fields: Record<string, unknown> = { ...op.fields };
      const base: Record<string, unknown> = { ...op.base };
      let next: DeckOp = op;
      for (const { field, value, cloud } of picks) {
        fields[field] = value;
        base[field] = cloud;
      }
      next = { ...op, fields, base: base as unknown as DeckCard };
      if (picks.some((p) => p.field === 'description')) delete (next as { openedDescription?: string }).openedDescription;
      return next;
    }
    case 'renameStack': {
      const title = picks.find((p) => p.field === 'title');
      return title ? { ...op, title: String(title.value), base: String(title.cloud) } : op;
    }
    case 'editComment': {
      const message = picks.find((p) => p.field === 'message');
      return message ? { ...op, message: String(message.value), base: String(message.cloud) } : op;
    }
    case 'updateLabel':
    case 'updateBoard': {
      const patch: Record<string, unknown> = { ...op.patch };
      const base: Record<string, unknown> = { ...(op.base ?? {}) };
      for (const { field, value, cloud } of picks) {
        patch[field] = value;
        base[field] = cloud;
      }
      return { ...op, patch, base } as unknown as DeckOp;
    }
    default:
      return op;
  }
}

/** The op with its hold ended (and its attempts starting over). */
function released<T extends DeckOp>(op: T): T {
  const { hold: _, ...rest } = op;
  return { ...rest, attempts: 0 } as T;
}

/** The plan for `resolution` of `conflict`, on which `op` is held. Throws when they don't fit. */
export function planResolution(conflict: Conflict, resolution: Resolution, op: DeckOp, ctx: ResolutionContext): ResolutionPlan {
  if (conflict.kind === 'fields' && resolution.kind === 'fields') return { op: resolveFields(conflict, resolution.choices, released(op)) };
  const choice = resolution.kind === 'option' ? resolution.option : undefined;
  const hold = op.hold ?? { conflict: conflict.id };
  switch (conflict.kind) {
    case 'editedDeleted':
      if (op.kind === 'editCard' || op.kind === 'moveCard') {
        if (choice === 'unarchive') return { op: { ...released(op), unarchive: true } };
        if (choice === 'restore') return restoreCard(op, ctx);
        if (choice === 'accept' || choice === 'keepArchived') return { dropCard: op.cardId };
      }
      if (op.kind === 'renameStack') {
        if (choice === 'recreate') {
          const tempId = ctx.temp();
          return {
            add: [{ kind: 'createStack', tempId, title: op.title, order: nextOrder(ctx.view.stacks) }],
            remap: { from: op.stackId, to: tempId },
          };
        }
        if (choice === 'accept') return {};
      }
      if (op.kind === 'editComment') {
        if (choice === 'post') return { add: [{ kind: 'addComment', cardId: op.cardId, message: op.message, draftRev: 0 }] };
        if (choice === 'discard') return {};
      }
      if (op.kind === 'updateLabel') {
        const title = op.patch.title ?? op.base?.title;
        const color = op.patch.color ?? op.base?.color;
        if (choice === 'recreate' && title && color) {
          const tempId = ctx.temp();
          return { add: [{ kind: 'createLabel', tempId, title, color }], remap: { from: op.labelId, to: tempId } };
        }
        if (choice === 'accept') return {};
      }
      break;
    case 'deletedEdited':
      if (op.kind === 'deleteCard') {
        if (choice === 'delete') return { op: { ...released(op), force: true } };
        if (choice === 'keep') return { refresh: true };
      }
      break;
    case 'containerDeleteChanged':
      if (op.kind === 'deleteStack' || op.kind === 'archiveBoard' || op.kind === 'deleteBoard') {
        if (choice === 'delete') return { op: { ...released(op), force: true } };
        if (choice === 'keep') return { refresh: true };
      }
      break;
    case 'moveClash':
      if (op.kind === 'moveCard' && hold.cloudStack !== undefined) {
        if (choice === 'mine') return { op: { ...released(op), base: { ...op.base, stackId: hold.cloudStack } } };
        if (choice === 'cloud') return { refresh: true };
      }
      break;
    case 'containerGone':
      if (hold.board && choice === 'discard') return { dropAll: true };
      if ((op.kind === 'addComment' || op.kind === 'editComment') && choice === 'discard') return {};
      if (hold.column && (op.kind === 'createCard' || op.kind === 'moveCard')) {
        if (choice === 'discard') return {};
        if (choice === 'recreate') {
          const tempId = ctx.temp();
          return {
            add: [{ kind: 'createStack', tempId, title: hold.column.title, order: nextOrder(ctx.view.stacks) }],
            op: { ...released(op), stackId: tempId },
            remap: { from: hold.column.id, to: tempId },
          };
        }
      }
      break;
    case 'readOnly':
      if (hold.board && choice === 'discard') return { dropAll: true };
      if (hold.board && choice === 'retry') return { op: released(op), refresh: true };
      break;
    case 'labelGone':
      if (op.kind === 'editCard' && op.fields.labels && hold.label) {
        const gone = hold.label.id;
        if (choice === 'drop') {
          return { op: { ...released(op), fields: { ...op.fields, labels: op.fields.labels.filter((id) => id !== gone) } } };
        }
        if (choice === 'recreate') {
          const tempId = ctx.temp();
          return {
            add: [{ kind: 'createLabel', tempId, title: hold.label.title, color: hold.label.color }],
            op: { ...released(op), fields: { ...op.fields, labels: op.fields.labels.map((id) => (id === gone ? tempId : id)) } },
            remap: { from: gone, to: tempId },
          };
        }
      }
      break;
  }
  throw new Error(`The resolution does not fit the conflict (${conflict.kind}).`);
}

/**
 * #40 Restore: a new card with my version of the gone one (its fields and tags), in its column
 * (for a move: the target), else the first column. Later ops on the old card follow the new one.
 */
function restoreCard(op: Extract<DeckOp, { kind: 'editCard' | 'moveCard' }>, ctx: ResolutionContext): ResolutionPlan {
  const card = op.kind === 'editCard' ? wantedCard(op) : { ...op.base, stackId: op.stackId };
  const column = ctx.view.stacks.find((s) => s.id === card.stackId) ?? ctx.view.stacks[0];
  if (!column) throw new ResolutionRefused('The board has no column to restore the card in.');
  const tempId = ctx.temp();
  const { title, description, duedate, done, labels } = cardFields(card);
  const add: NewDeckOp[] = [{ kind: 'createCard', tempId, stackId: column.id, title, order: 0, fields: { description, duedate } }];
  if (done || labels.length) {
    const base: DeckCard = { ...card, id: tempId, stackId: column.id, done: null, labels: [] };
    add.push({
      kind: 'editCard', cardId: tempId, base, shownLabels: [],
      fields: { ...(done ? { done } : {}), ...(labels.length ? { labels } : {}) },
    });
  }
  return { add, remap: { from: op.cardId, to: tempId } };
}

/** Why the op can't go on, for a board without a `ConflictCenter` (the op is refused instead). */
export function conflictReason(draft: ConflictDraft): string {
  const what = draft.object.type === 'stack' ? 'column' : draft.object.type === 'label' ? 'tag' : draft.object.type;
  switch (draft.kind) {
    case 'fields':
      return `The ${what} was changed in the cloud too.`;
    case 'editedDeleted':
      return draft.options === CARD_ARCHIVED ? 'The card was archived in the cloud.' : `The ${what} was deleted in the cloud.`;
    case 'deletedEdited':
      return 'The card was changed in the cloud.';
    case 'moveClash':
      return 'The card was moved in the cloud.';
    case 'containerGone':
      if (draft.hold?.board) return 'The board was deleted in the cloud.';
      return draft.object.type === 'comment' ? 'The card was deleted in the cloud.' : 'The column was deleted in the cloud.';
    case 'containerDeleteChanged':
      return 'Cards were added in the cloud.';
    case 'labelGone':
      return 'The tag was deleted in the cloud.';
    case 'readOnly':
      return 'You can no longer change this board.';
    default:
      return 'It was changed in the cloud.';
  }
}
