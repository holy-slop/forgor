/** iOS system colours that read on light and dark backgrounds. */
export const TAG_PALETTE: readonly string[] = [
  '#FF3B30', '#FF9500', '#FFCC00', '#34C759', '#00C7BE', '#30B0C7',
  '#007AFF', '#5856D6', '#AF52DE', '#FF2D55', '#A2845E', '#32ADE6',
];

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
