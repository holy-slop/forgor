import { useState, type ReactNode } from 'react';

import type { BoardSession } from '../../data/store/boardSession';
import type { Label } from '../../model';
import { sameColor } from '../../model/color';
import { SettingsSheet } from '../../ui/details/SettingsSheet';
import { TAG_SWATCHES } from '../../ui/tagColor';
import { displayColor } from './board';
import { labelIdsOf } from './details';

/** What the New Tag page shows. Each opening starts a new form; the last one stays rendered while the sheet slides away. */
export function useLabelPage(name: string | undefined) {
  const open = name !== undefined;
  const [shown, setShown] = useState({ name: name ?? '', open, seq: 0 });
  // Another name can follow at once, without a closed page between.
  if (open !== shown.open || (open && name !== shown.name)) {
    setShown({ name: name ?? shown.name, open, seq: shown.seq + (open ? 1 : 0) });
  }
  return shown;
}

/**
 * The New Tag and Edit Tag page (a `SettingsSheet` with the tag swatches). Without `label` Done
 * creates a tag named as typed; with it Done renames and recolours that tag. Either way the board
 * changes at once and `onDone` gets the tag's id. A name another tag has keeps Done off.
 */
export function LabelForm({ initial, label, session, nested, onDone, onClose, alert }: {
  initial: string;
  label?: Label;
  session: BoardSession;
  /** Android: a page among others in its sheet (`SettingsSheetProps`). */
  nested?: boolean;
  onDone(labelId: string): void;
  onClose(): void;
  alert?: ReactNode;
}) {
  const { board, labels } = session.getSnapshot();
  const [title, setTitle] = useState(initial.trim());
  const start = displayColor(label?.color ?? board.color);
  const duplicate = labelIdsOf(labels.filter((l) => l.id !== label?.id), [title]).length > 0;
  return (
    <SettingsSheet nested={nested} title={label ? 'Edit Tag' : 'New Tag'} name={initial} color={start} badge="tag.fill"
      placeholder="Tag Name" autoFocus swatches={TAG_SWATCHES} tint={displayColor(board.color)}
      saveDisabled={duplicate} note={duplicate ? 'A tag with this name already exists.' : undefined}
      footer={alert} onCancel={onClose} onChange={(draft) => setTitle(draft.name.trim())}
      testIDs={{
        name: 'new-label-title', color: 'new-label-color', swatch: 'new-label-swatch-',
        save: label ? 'save-label' : 'create-card-label', cancel: 'cancel-new-label',
      }}
      onSave={({ name, color }) => {
        if (label) {
          // Only what changed (byte-for-byte rule): a title with surrounding spaces or a lowercase
          // colour stays as it is unless edited.
          const renamed = name !== label.title.trim();
          const recoloured = !sameColor(color, displayColor(label.color));
          if (renamed || recoloured) {
            session.updateLabel(label.id, { ...(renamed ? { title: name } : {}), ...(recoloured ? { color } : {}) });
          }
          onDone(label.id);
          return;
        }
        const id = session.createLabel(name, color);
        if (id) onDone(id);
      }} />
  );
}
