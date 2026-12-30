import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { LIST_ICONS } from '../details/settingsOptions';
import { symbol } from '../symbols';

/** Every SF Symbol there is, from the types `@expo/ui` uses. */
const SF_SYMBOLS = new Set(Array.from(
  readFileSync(require.resolve('sf-symbols-typescript/dist/index.d.ts'), 'utf8').matchAll(/\| '([^']+)'/g), ([, name]) => name));

function files(directory: string): string[] {
  return readdirSync(directory).flatMap(name => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : files(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

/** The SF Symbols the app names: any string with a dot in it that is one, and single words on a line about icons. */
const used = [...new Set(files(join(__dirname, '../..')).flatMap(path => {
  const source = readFileSync(path, 'utf8');
  return [
    ...Array.from(source.matchAll(/['"]([a-z0-9]+(?:\.[a-z0-9]+)+)['"]/g), ([, name]) => name),
    ...source.split('\n').filter(line => /systemName|systemImage|symbol|icon/i.test(line))
      .flatMap(line => Array.from(line.matchAll(/['"]([a-z]+)['"]/g), ([, name]) => name)),
  ];
}))].filter(name => SF_SYMBOLS.has(name) && name !== 'info' /* a sheet's name */).sort();

it('finds the symbols in the source', () => {
  expect(used).toEqual(expect.arrayContaining(['list.bullet', 'rectangle.stack.fill', 'gearshape', 'iphone', 'plus']));
});

it.each([...new Set([...LIST_ICONS, ...used])])('%s has a Material Symbol of its own', name => {
  const image = symbol(name);
  expect(image).toBeTruthy();
  const same = [...new Set([...LIST_ICONS, ...used])].filter(other => symbol(other) === image);
  expect(same).toEqual([name]);
});

it('shows the list icon for a name it does not know, and for none', () => {
  expect(symbol('no.such')).toBe(symbol('list.bullet'));
  expect(symbol('')).toBe(symbol('list.bullet'));
  expect(symbol(undefined)).toBe(symbol('list.bullet'));
  expect(symbol('constructor')).toBe(symbol('list.bullet'));
});
