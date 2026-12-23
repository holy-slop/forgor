/** The same colour: letter case, a leading '#' and a trailing opaque alpha (FF) don't count. */
export function sameColor(a: string | undefined, b: string | undefined) {
  const key = (c = '') => c.replace(/^#/, '').toUpperCase().replace(/^([0-9A-F]{6})FF$/, '$1');
  return key(a) === key(b);
}
