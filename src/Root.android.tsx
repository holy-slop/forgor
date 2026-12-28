import { Host, Text } from '@expo/ui/jetpack-compose';

import type { RootProps } from './rootProps';

export type { AccountPlatform, DeviceStorage } from './rootProps';

/** Android's `Root`. A screen is imported here only once it has an Android view. */
export function Root(_props: RootProps) {
  return (
    <Host style={{ flex: 1 }}>
      <Text>Forgor</Text>
    </Host>
  );
}
