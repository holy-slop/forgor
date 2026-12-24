import { setStringAsync } from 'expo-clipboard';

/** Copies text to the system clipboard. Resolves true if it was copied; never rejects. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await setStringAsync(text);
    return true;
  } catch {
    return false;
  }
}
