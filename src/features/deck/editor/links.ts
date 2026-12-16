import { Alert } from 'react-native';

export { openLinkNatively } from '../../../platform/openLinkNatively';

/** Default for `onRequestLink`: an iOS prompt. Resolves `null` on Cancel, `''` to remove the link. */
export function promptForLink(currentHref: string): Promise<string | null> {
  return new Promise((resolve) => {
    Alert.prompt(
      currentHref ? 'Edit Link' : 'Add Link',
      currentHref ? 'Leave empty to remove the link.' : undefined,
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(null) },
        { text: 'OK', isPreferred: true, onPress: (value?: string) => resolve((value ?? '').trim()) },
      ],
      'plain-text',
      currentHref,
      'url'
    );
  });
}
