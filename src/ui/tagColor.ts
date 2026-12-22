/** iOS system colours that read on light and dark backgrounds, with their names (New Tag swatches). */
export const TAG_SWATCHES: readonly (readonly [name: string, hex: string])[] = [
  ['Red', '#FF3B30'], ['Orange', '#FF9500'], ['Yellow', '#FFCC00'], ['Green', '#34C759'],
  ['Mint', '#00C7BE'], ['Teal', '#30B0C7'], ['Blue', '#007AFF'], ['Indigo', '#5856D6'],
  ['Purple', '#AF52DE'], ['Pink', '#FF2D55'], ['Brown', '#A2845E'], ['Cyan', '#32ADE6'],
];

/** The swatch colours, in order (the order picks a tag's stable colour: keep it). */
export const TAG_PALETTE: readonly string[] = TAG_SWATCHES.map(([, hex]) => hex);

const key = (text: string) => text.trim().toLowerCase();

// FNV-1a, 32 bit.
function hash(text: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/** A Deck label with the same name wins (first board first); otherwise a stable palette colour. */
export function tagColor(tag: string, deckLabels: readonly { title: string; color: string }[]): string {
  const k = key(tag);
  const label = deckLabels.find(l => key(l.title) === k);
  if (label) return '#' + label.color.replace(/^#/, '');
  return TAG_PALETTE[hash(k) % TAG_PALETTE.length];
}
