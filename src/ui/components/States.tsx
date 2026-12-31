import { Button, ContentUnavailableView, ProgressView } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, tint } from '@expo/ui/swift-ui/modifiers';
import type { ComponentProps } from 'react';

import { DEFAULT_LIST_COLOR, rowChrome } from '../theme';

type Accent = { color?: string };

export function EmptyState({ symbol, title, message, action, color = DEFAULT_LIST_COLOR }: Accent & {
  symbol: NonNullable<ComponentProps<typeof ContentUnavailableView>['systemImage']>;
  title: string;
  message?: string;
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

export function LoadingState({ color = DEFAULT_LIST_COLOR }: Accent) {
  return <ProgressView modifiers={[...rowChrome(10), tint(color), accessibilityLabel('Loading')]} />;
}
