import * as WebBrowser from 'expo-web-browser';
import { Alert, Linking } from 'react-native';

/**
 * Default for `onOpenLink`: web links open in the in-app browser, `mailto:`/`tel:` in their apps.
 * Anything else (relative attachment paths, `javascript:`, app-internal schemes) is ignored.
 */
export async function openLinkNatively(href: string): Promise<void> {
  try {
    if (/^https?:\/\//i.test(href)) await WebBrowser.openBrowserAsync(href);
    else if (/^(mailto|tel):/i.test(href)) await Linking.openURL(href);
  } catch {
    // Nothing useful to show: the link just does not open.
  }
}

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
