import { Button, ContentUnavailableView, HStack, ProgressView, Text } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, tint } from '@expo/ui/swift-ui/modifiers';
import type { ComponentProps } from 'react';

import { DEFAULT_LIST_COLOR, rowChrome } from '../theme';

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
  kind: 'error' | 'offline';
  onDismiss?: () => void;
  action?: BannerAction;
}) {
  return (
    <HStack spacing={12} modifiers={[...rowChrome(10), tint(color), buttonStyle('borderless')]}>
      <Text>{message}</Text>
      <Button label="Retry" testID={testID + '-retry'} onPress={onRetry}
        modifiers={[buttonStyle('borderless'), accessibilityLabel(kind === 'offline' ? 'Retry connection' : 'Retry failed action')]} />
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

export function OfflineBanner(props: RetryProps) {
  return <Banner kind="offline" message="You're offline. Changes will be sent when you're back online." {...props} />;
}

export function LoadingState({ color = DEFAULT_LIST_COLOR }: Accent) {
  return <ProgressView modifiers={[...rowChrome(10), tint(color), accessibilityLabel('Loading')]} />;
}
