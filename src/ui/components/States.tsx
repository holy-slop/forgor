import { Button, ContentUnavailableView, HStack, ProgressView, Text } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, font, foregroundStyle, tint } from '@expo/ui/swift-ui/modifiers';
import type { ComponentProps } from 'react';

import { DEFAULT_LIST_COLOR, rowChrome, SECONDARY } from '../theme';

type Accent = { color?: string };

export function EmptyState({ symbol, title, message, action, color = DEFAULT_LIST_COLOR }: Accent & {
  symbol: NonNullable<ComponentProps<typeof ContentUnavailableView>['systemImage']>;
  title: string;
  message: string;
  action?: { label: string; onPress: () => void; testID?: string };
}) {
  return (
    <ContentUnavailableView
      systemImage={symbol}
      title={title}
      description={message}
      modifiers={[...rowChrome(10), tint(color)]}
      actions={action && (
        <Button label={action.label} onPress={action.onPress} testID={action.testID ?? 'empty-action'}
          modifiers={[buttonStyle('bordered'), accessibilityLabel(action.label)]} />
      )}
    />
  );
}

type RetryProps = Accent & { testID?: string; onRetry: () => void };

/** An extra button after Retry, e.g. "Revert" for a refused write. */
export type BannerAction = { label: string; onPress: () => void; accessibilityLabel: string };

function Banner({ message, kind, testID = kind, onRetry, onDismiss, action, color = DEFAULT_LIST_COLOR }: RetryProps & {
  message: string;
  kind: 'error';
  onDismiss?: () => void;
  action?: BannerAction;
}) {
  return (
    <HStack spacing={12} modifiers={[...rowChrome(10), tint(color), buttonStyle('borderless')]}>
      <Text>{message}</Text>
      <Button label="Retry" testID={testID + '-retry'} onPress={onRetry}
        modifiers={[buttonStyle('borderless'), accessibilityLabel('Retry failed action')]} />
      {action && (
        <Button label={action.label} testID={testID + '-action'} onPress={action.onPress}
          modifiers={[buttonStyle('borderless'), accessibilityLabel(action.accessibilityLabel)]} />
      )}
      {onDismiss && (
        <Button label="Dismiss" testID={testID + '-dismiss'} onPress={onDismiss}
          modifiers={[buttonStyle('borderless'), accessibilityLabel('Dismiss message')]} />
      )}
    </HStack>
  );
}

/** A failure shown as state. Without `onDismiss` it stays until the failure is resolved. */
export function ErrorBanner(props: RetryProps & { message: string; onDismiss?: () => void; action?: BannerAction }) {
  return <Banner kind="error" {...props} />;
}

/**
 * The quiet status line: the device store's trouble (sending waits until it is resolved), one
 * secondary footnote row per line, no buttons (pull to refresh tries again). Render it only when
 * there are lines. Being offline is never shown.
 */
export function StatusLine({ lines }: { lines: readonly string[] }) {
  return (
    <>
      {lines.map((line) => (
        <Text key={line} modifiers={[...rowChrome(6), font({ textStyle: 'footnote' }), foregroundStyle(SECONDARY)]}>
          {line}
        </Text>
      ))}
    </>
  );
}

export function LoadingState({ color = DEFAULT_LIST_COLOR }: Accent) {
  return <ProgressView modifiers={[...rowChrome(10), tint(color), accessibilityLabel('Loading')]} />;
}
