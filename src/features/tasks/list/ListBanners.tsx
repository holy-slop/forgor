import { Button, HStack, Spacer, Text } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle } from '@expo/ui/swift-ui/modifiers';
import { OFFLINE_TEXT } from '../../../data/errorText';
import type { TaskListController } from '../../../data/taskListController';
import { ErrorBanner, StatusLine } from '../../../ui/components/States';
import { statusLines } from '../../../ui/statusLine';
import { rowChrome } from '../../../ui/theme';
import type { MoveBatch } from '../listLogic';
import type { Panel } from '../ListPanel';
import { KeptRows } from './KeptRows';

type Snapshot = ReturnType<TaskListController['getSnapshot']>;

/**
 * What sits above the rows: the status line (offline with the list's waiting changes, or the device
 * store's trouble), the sync error, refused reminders, titles that could not be kept, and the
 * pending move. Rendered as a fragment: these are List children.
 */
export function ListBanners({
  controller,
  snap,
  offline,
  accent,
  batch,
  sync,
  openPanel,
  dismissBatch,
}: {
  controller: TaskListController;
  snap: Snapshot;
  /** The account is offline: a failure to reach the server is the status line, not a banner (as on Home). */
  offline: boolean;
  accent: string;
  batch?: MoveBatch;
  sync: () => void;
  openPanel: (panel: Panel) => void;
  dismissBatch: () => void;
}) {
  const error = offline && snap.error === OFFLINE_TEXT ? undefined : snap.error;
  // The storage trouble stays said once its banner is dismissed (sending waits for it). Kept titles
  // never sync: they are not changes waiting.
  const lines = statusLines({
    offline,
    waiting: snap.pending - snap.kept.length,
    storage: snap.storage !== error ? snap.storage : undefined,
  });
  return (
    <>
      {lines.length ? <StatusLine lines={lines} /> : null}
      {error ? (
        <ErrorBanner testID="sync-error" message={error} color={accent} onRetry={sync}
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
