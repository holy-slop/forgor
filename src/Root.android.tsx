import { Host, Text } from '@expo/ui/jetpack-compose';
import { testID } from '@expo/ui/jetpack-compose/modifiers';

import type { RootProps } from './rootProps';

export type { AccountPlatform, DeviceStorage } from './rootProps';

/** Android's `Root`. A screen is imported here only once it has an Android view. */
export function Root(_props: RootProps) {
  return (
    <Host style={{ flex: 1 }}>
      <Text modifiers={[testID('app-placeholder')]}>Forgor</Text>
    </Host>
  );
}
