import * as WebBrowser from 'expo-web-browser';
import { Linking } from 'react-native';

/**
 * Web links open in the in-app browser, `mailto:`/`tel:` in their apps.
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
