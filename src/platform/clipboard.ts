import { setStringAsync } from 'expo-clipboard';

/** Copies text to the system clipboard (recovery text the user may paste elsewhere). */
export async function copyText(text: string): Promise<void> {
  await setStringAsync(text);
}
