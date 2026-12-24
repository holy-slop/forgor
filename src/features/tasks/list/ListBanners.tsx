import { Button, HStack, Spacer, Text } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle } from '@expo/ui/swift-ui/modifiers';
import type { TaskListController } from '../../../data/taskListController';
import { ErrorBanner } from '../../../ui/components/States';
import { rowChrome } from '../../../ui/theme';
import type { MoveBatch } from '../listLogic';
import type { Panel } from '../ListPanel';
import { KeptRows } from './KeptRows';

type Snapshot = ReturnType<TaskListController['getSnapshot']>;

/**
 * What sits above the rows: the sync error, refused reminders, titles that could not be kept,
 * and the pending move. Rendered as a fragment: these are List children.
 */
export function ListBanners({
  controller,
  snap,
  accent,
  batch,
  sync,
  openPanel,
  dismissBatch,
}: {
  controller: TaskListController;
  snap: Snapshot;
  accent: string;
  batch?: MoveBatch;
  sync: () => void;
  openPanel: (panel: Panel) => void;
  dismissBatch: () => void;
}) {
  return (
    <>
      {snap.error ? (
        <ErrorBanner testID="sync-error" message={snap.error} color={accent} onRetry={sync}
          onDismiss={() => controller.dismissError()} />
      ) : null}
      {snap.refused.map((r) => (
        <ErrorBanner key={r.uid} testID={'refused-' + r.uid} message={r.message} color={accent} onRetry={sync}
          action={{
            label: r.onServer ? 'Revert' : 'Discard',
            accessibilityLabel: r.onServer ? 'Revert to server version' : 'Discard unsaved reminder',
            onPress: () => void controller.revert(r.uid).catch(() => {}),
          }} />
      ))}
      <KeptRows controller={controller} />
      {snap.refusedEdit ? (
        <HStack modifiers={rowChrome(10)}>
          <Text>{'Unsaved title: ' + snap.refusedEdit.title}</Text>
          <Button
            label="Discard"
            testID="discard-title"
            modifiers={[buttonStyle('borderless'), accessibilityLabel('Discard unsaved title')]}
            onPress={() => {
              if (snap.refusedEdit) controller.discardRefusedEdit(snap.refusedEdit);
            }}
          />
        </HStack>
      ) : null}
      {batch ? (
        <HStack modifiers={rowChrome(10)}>
          <Button
            label={batch.message ? 'Retry Move' : 'Move Results'}
            testID="move-results"
            modifiers={[buttonStyle('borderless'), accessibilityLabel(batch.message ? 'Retry Move' : 'Move Results')]}
            onPress={() => openPanel({ kind: 'move' })}
          />
          <Spacer />
          <Button
            label="Dismiss"
            testID="dismiss-move"
            modifiers={[buttonStyle('borderless'), accessibilityLabel('Dismiss move results and forget retry')]}
            onPress={dismissBatch}
          />
        </HStack>
      ) : null}
    </>
  );
}
