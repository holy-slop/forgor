import { testID } from '@expo/ui/jetpack-compose/modifiers';

import { onFirstLine } from '../../../modules/forgor-compose';
import { Glyph } from './Glyph';

/**
 * The trailing mark of a task or card row waiting on an unresolved conflict. Its testID is
 * `held-task-<uid>` or `held-card-<id>`, on every screen. It is on the title's first line.
 */
export function HeldMark({ kind, id }: { kind: 'task' | 'card'; id: string }) {
  return (
    <Glyph name="exclamationmark.triangle" size={18} tint="#FF9500" label="Conflict"
      modifiers={[onFirstLine(), testID(`held-${kind}-${id}`)]} />
  );
}
