import { useState } from 'react';

import { tagKey, tagRenameTarget } from '../../model';
import { tagConfirmText, type TagScope } from './tagEdit';

type Confirm = { kind: 'rename'; to: string } | { kind: 'delete' };

export interface TagSettingsProps {
  tag: string;
  scope: TagScope;
  /** The tag's colour (badge and name). */
  color?: string;
  /** The other tags' names, to tell a merge. */
  others?: readonly string[];
  onRename(to: string): void;
  onDelete(): void;
  onClose(): void;
}

/** The new name, whether it merges two tags, and the question before a rename or deletion. */
export function useTagSettings({ tag, scope, others = [], onRename, onDelete, onClose }: Omit<TagSettingsProps, 'color'>) {
  const [name, setName] = useState(tag);
  const [confirm, setConfirm] = useState<Confirm>();
  const target = tagRenameTarget(tag, name);
  const key = tagKey(target ?? tag);
  const merge = target && key !== tagKey(tag) ? others.find(o => tagKey(o) === key) : undefined;
  const confirmed = () => {
    const current = confirm;
    setConfirm(undefined);
    if (current?.kind === 'rename') onRename(current.to);
    else if (current) onDelete();
  };
  const action = confirm?.kind === 'rename' ? 'Rename' : 'Delete';
  return {
    setName, confirm, setConfirm, confirmed, action, saveDisabled: target === '',
    question: confirm ? tagConfirmText(confirm.kind, tag, scope, confirm.kind === 'rename' ? confirm.to : undefined) : '',
    note: merge ? `‘${merge}’ already exists. The two tags will be merged.` : undefined,
    submit(name: string) {
      const to = tagRenameTarget(tag, name);
      if (to === null) onClose();
      else if (to) setConfirm({ kind: 'rename', to });
    },
  };
}
