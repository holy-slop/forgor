import { Button, SwipeActions } from '@expo/ui/swift-ui';
import { tint } from '@expo/ui/swift-ui/modifiers';

import type { RowActions } from './useRowActions';

/**
 * A task row's swipe actions (children of the row's `SwipeActions`):
 * - swipe right: Indent (under the nearest visible sibling) and Outdent, no full swipe, because a
 *   long swipe should not re-nest a task;
 * - swipe left: Delete (full swipe).
 */
export function TaskSwipeActions({
  uid,
  depth,
  canIndent,
  actions,
}: {
  uid: string;
  depth: number;
  canIndent: boolean;
  actions: RowActions;
}) {
  return (
    <>
      {canIndent || depth > 0 ? (
        <SwipeActions.Actions edge="leading" allowsFullSwipe={false}>
          {canIndent ? (
            <Button
              label="Indent"
              systemImage="increase.indent"
              onPress={() => actions.indent(uid)}
              modifiers={[tint('#8E8E93')]}
            />
          ) : null}
          {depth > 0 ? (
            <Button
              label="Outdent"
              systemImage="decrease.indent"
              onPress={() => actions.outdent(uid)}
              modifiers={[tint('#636366')]}
            />
          ) : null}
        </SwipeActions.Actions>
      ) : null}
      <SwipeActions.Actions edge="trailing" allowsFullSwipe>
        <Button label="Delete" systemImage="trash" role="destructive" onPress={() => actions.remove(uid)} />
      </SwipeActions.Actions>
    </>
  );
}
