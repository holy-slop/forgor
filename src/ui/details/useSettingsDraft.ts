import { useState, type ReactNode } from 'react';

import { sameColor } from '../../model/color';
import { DEFAULT_LIST_COLOR } from '../color';
import { useEditingActivity } from '../editingActivity';

export interface SettingsDraft {
  /** As typed; `onSave` gets it trimmed. */
  name: string;
  /** `#RRGGBB`, or '' when the sheet has no colour. */
  color: string;
  /** The SF Symbol, or '' when the sheet has no icon picker. */
  icon: string;
}

/** The ids of the controls. `swatch` is a prefix: the colour's name follows. */
export interface SettingsTestIDs { name: string; color: string; save: string; cancel: string; swatch: string }

const DEFAULT_IDS: SettingsTestIDs = {
  name: 'settings-name', color: 'settings-color', save: 'settings-save', cancel: 'settings-cancel', swatch: 'color-',
};

export interface SettingsSheetProps {
  title: string;
  name: string;
  color?: string;
  icon?: string;
  badge?: string;
  /** The badge's and name's colour when the sheet has no colour of its own (a tag's colour). */
  badgeColor?: string;
  /** The name field's placeholder, also its spoken label. */
  placeholder: string;
  autoFocus?: boolean;
  swatches?: readonly (readonly [name: string, hex: string])[];
  /** Another reason Done is off (a taken name); a blank name always turns it off. */
  saveDisabled?: boolean;
  /** A line under the name (why Done is off). */
  note?: string;
  error?: string;
  /** Saving or not allowed: the form and Done are off. */
  disabled?: boolean;
  /** Cancel is off too. On Android nothing else closes the sheet then; on iOS its owner sees to that (`interactiveDismissDisabled`). */
  cancelDisabled?: boolean;
  /**
   * Something outside the draft has unsaved changes (a group's lists, a smart list's filters, a new item's Location). On Android the
   * sheet then asks before it closes, as it does for the draft itself; on iOS swiping it away discards both.
   */
  dirty?: boolean;
  /** Android: a page of a sheet that has others. Back leads to the one before, as Cancel does, but asks first when something was changed. */
  nested?: boolean;
  /** The list is in edit mode, so `children` with `List.ForEach onMove` show drag handles. */
  editMode?: boolean;
  /** Accent of the header buttons and controls. */
  tint?: string;
  /** Anchors beside the form (alerts). */
  footer?: ReactNode;
  testIDs?: Partial<SettingsTestIDs>;
  /** Every edit of the draft (a parent that swaps pages keeps it). */
  onChange?(draft: SettingsDraft): void;
  onSave(draft: SettingsDraft): void;
  onCancel(): void;
  children?: ReactNode;
}

/** The draft of a settings page. */
export function useSettingsDraft({
  name, color, icon, badge, badgeColor, saveDisabled, disabled: blocked, testIDs, onChange, onSave,
}: Omit<SettingsSheetProps, 'title' | 'placeholder' | 'onCancel'>) {
  const ids = { ...DEFAULT_IDS, ...testIDs };
  // Mounted only while its sheet shows: the conflict editor waits for it to close.
  useEditingActivity(true);
  const [draft, setDraft] = useState<SettingsDraft>({ name, color: color ?? '', icon: icon ?? '' });
  const update = (patch: Partial<SettingsDraft>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    onChange?.(next);
  };
  const accent = draft.color || badgeColor || DEFAULT_LIST_COLOR;
  const preview = icon !== undefined ? draft.icon : badge;
  const changed = draft.name !== name || !sameColor(draft.color, color ?? '') || draft.icon !== (icon ?? '');
  const off = !draft.name.trim() || blocked || saveDisabled;
  return { ids, draft, changed, update, accent, preview, off, save: () => { if (!off) onSave({ ...draft, name: draft.name.trim() }); } };
}
