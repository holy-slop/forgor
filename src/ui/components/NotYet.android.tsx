import { Column, Row, Text, TextButton } from '@expo/ui/jetpack-compose';
import { fillMaxSize, fillMaxWidth, padding, testID, weight } from '@expo/ui/jetpack-compose/modifiers';
import type { ReactNode } from 'react';

import { Sheet, spoken } from '../../../modules/forgor-compose';
import { useGoBack } from '../navigation';
import { Screen } from '../Screen';
import { useColors } from '../theme';
import { EmptyState } from './States';

/*
 * Stand-ins for what has no Android view yet. A later task replaces the `.android.tsx` file that shows one;
 * the last one deletes this file.
 */

export function NotYet() {
  return (
    <Column modifiers={[testID('not-yet'), fillMaxWidth()]}>
      <EmptyState symbol="wand.and.stars" title="Not on Android yet" message="This part of Forgor is still being built for Android." />
    </Column>
  );
}

export function NotYetScreen({ title }: { title: string }) {
  return <Screen title={title} onBack={useGoBack()}><NotYet /></Screen>;
}

/** The content of a sheet. */
export function NotYetPage({ title, onClose, children }: { title: string; onClose(): void; children?: ReactNode }) {
  const { onSurface } = useColors();
  return (
    <Column modifiers={[fillMaxSize()]}>
      <Row verticalAlignment="center" modifiers={[fillMaxWidth(), padding(16, 0, 8, 8)]}>
        <Text color={onSurface} style={{ typography: 'titleLarge' }} modifiers={[weight(1), spoken({ heading: true })]}>{title}</Text>
        <TextButton onClick={onClose} modifiers={[testID('not-yet-done')]}><Text>Done</Text></TextButton>
      </Row>
      <NotYet />
      {children}
    </Column>
  );
}

export function NotYetSheet({ title, isPresented, onClose }: { title: string; isPresented: boolean; onClose(): void }) {
  const { surfaceContainer } = useColors();
  return (
    <Sheet isPresented={isPresented} onClose={onClose} containerColor={surfaceContainer}>
      <NotYetPage title={title} onClose={onClose} />
    </Sheet>
  );
}
