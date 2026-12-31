import * as WebBrowser from 'expo-web-browser';
import { Linking } from 'react-native';

const isWeb = (href: string) => /^https?:\/\//i.test(href);
const isForApp = (href: string) => /^(mailto|tel):/i.test(href);

/** Whether a tap on the link does anything. */
export const canOpenLink = (href: string) => isWeb(href) || isForApp(href);

/**
 * Web links open in the in-app browser, `mailto:`/`tel:` in their apps.
 * Anything else (relative attachment paths, `javascript:`, app-internal schemes) is ignored.
 */
export async function openLinkNatively(href: string): Promise<void> {
  try {
    if (isWeb(href)) await WebBrowser.openBrowserAsync(href);
    else if (isForApp(href)) await Linking.openURL(href);
  } catch {
    // Nothing useful to show: the link just does not open.
  }
}
