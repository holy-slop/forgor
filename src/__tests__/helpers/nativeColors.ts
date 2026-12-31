import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/*
 * What Expo's Android converter does with colours (ColorTypeConverter.kt): one it doesn't know throws
 * while the view is made, which ends the app. The mocks of native views throw the same way.
 */

const folderOf = (name: string) => dirname(require.resolve(name + '/package.json'));
const CONVERTER = readFileSync(join(folderOf('expo-modules-core'), 'android/src/main/java/expo/modules/kotlin/types/ColorTypeConverter.kt'), 'utf8');
/** The converter's own names and its patterns for `rgb()`, `hsl()` and `hwb()`, from its source. */
const NAMES = new Set([...CONVERTER.matchAll(/^ {2}"([a-z]+)" to arrayOf/gm)].map(m => m[1]));
const NUMBER = /val NUM = """(.+)"""/.exec(CONVERTER)![1];
const FUNCTIONS = [...CONVERTER.matchAll(/"""((?:rgb|hsl|hwb).+)"""/g)].map(m => new RegExp(`^${m[1].replaceAll('$NUM', () => NUMBER)}$`));

/** A native colour prop, or the field of a record or modifier that is one. */
export const isColorName = (name: string) => /color$/i.test(name) || name === 'tint' || name === 'background';

/** Does Expo's converter take it? Every colour prop is nullable. */
export function isNativeColor(value: unknown): boolean {
  if (value === undefined || value === null || typeof value === 'number') return true;
  // `PlatformColor` and `DynamicColorIOS`.
  if (typeof value === 'object') return 'resource_paths' in value;
  if (typeof value !== 'string') return false;
  const color = value.trim().toLowerCase();
  return NAMES.has(color) || /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(color) || FUNCTIONS.some(form => form.test(color));
}

/** Throws for a colour the native view would throw for, also in its modifiers, records and lists. */
export function checkColors(view: string, props: object): void {
  const look = (value: unknown, path: string, depth: number) => {
    if (typeof value !== 'object' || value === null || depth > 6 || '$$typeof' in value) return;
    for (const [name, inner] of Object.entries(value)) {
      if (name === 'children') continue;
      const at = `${path}.${name}`;
      if (isColorName(name) ? !isNativeColor(inner) : name === 'colorOverrides' && !Object.values(inner ?? {}).every(isNativeColor)) {
        throw new Error(`${at} is no colour for Android: ${JSON.stringify(inner)}`);
      }
      look(inner, at, depth + 1);
    }
  };
  look(props, view, 0);
}
