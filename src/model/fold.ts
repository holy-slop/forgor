/** Letters that Unicode decomposition does not split into base letter + mark. */
const SPECIAL_FOLDS: Record<string, string> = { ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', ł: 'l', đ: 'd', ð: 'd', þ: 'th', ı: 'i' };

/** Lower case without diacritics, for matching ("Ærøskøbing Straße" -> "aeroskobing strasse"). */
export function foldText(text: string): string {
  let s = text.toLowerCase();
  if (typeof s.normalize === 'function') s = s.normalize('NFD').replace(/[̀-ͯ]/g, '');
  return s.replace(/[ßæœøłđðþı]/g, (c) => SPECIAL_FOLDS[c] ?? c);
}
