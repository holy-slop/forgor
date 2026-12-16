import { en, de, fr, ja, pt, nl, zh, ru, es, uk, it, sv, fi, vi, id, ar } from 'chrono-node';
import { dayString } from './details/dueLogic';

const parsers: Record<string, Pick<typeof en, 'parse'>> = {
  en,
  de,
  fr,
  ja,
  pt,
  nl,
  zh,
  ru,
  es,
  uk,
  it,
  sv,
  fi,
  vi,
  id,
  ar,
};

// Chrono infers meridiem even for bare 24-hour times. Check the actual
// words in the match instead of relying on isCertain('meridiem').
const cues: Record<string, RegExp> = {
  de: /(?:^|\s)(?:um|von)\s*\d|\d\s*Uhr\b/i,
  fr: /(?:^|\s)[àa]\s*\d|\dh/i,
  es: /(?:^|\s)(?:las?|al?|de|del)\s*\d/i,
  pt: /(?:^|\s)(?:ao?|às?|das?|de|do)\s*\d/i,
  it: /(?:^|\s)(?:alle?|dalle?)\s*\d|\bdi (?:sera|notte|mattina|pomeriggio)\b/i,
  nl: /(?:^|\s)om\s*\d|\d\s*uur\b/i,
  fi: /(?:^|\s)(?:klo|kello)\s*\d/i,
  sv: /(?:^|\s)(?:kl\.?|klockan)\s*\d/i,
  id: /(?:^|\s)(?:pukul|pkl\.?|jam)\s*\d|\d\s*(?:pagi|siang|sore|petang|malam)/i,
  vi: /(?:lúc|vào)\s*\d|\d\s*giờ/i,
  ru: /(?:^|\s)(?:в|с)\s*\d|\d\s*(?:утра|вечера|после полудня)/i,
  uk: /(?:^|\s)(?:в|у|о|об|з|із|від)\s*\d|\d\s*(?:ранку|вечора|по обіді|після обіду)/i,
  ar: /(?:في|تمام|الساعة|ساعة|من)\s*\d|\d\s*(?:صباح|مساء|ليل|عصر|ظهر)/,
  ja: /午前|午後|時/,
  zh: /上午|下午|晚上|点|點|时|時/,
};
const englishCue =
  /(?:^|\s)(?:at|from)\s*\d|\d\s*(?:[ap]\.?m\b|o\W*clock|at night|in the (?:morning|afternoon))/i;
const numericPair = /\d+\s*[/.–-]\s*\d+/g;
const fullDate = /\b(?:\d{4}[/.-]\d{1,2}[/.-]\d{1,2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})\b/g;

export function parseDatePhrase(text: string, now: Date, locale: string) {
  const language = locale.split(/[-_]/)[0].toLowerCase();
  const local = /^en[-_]GB/i.test(locale) ? en.GB : (parsers[language] ?? en);
  // Preserve offsets when hiding dates with an explicit year. Block the
  // whole rejected span so fallback English cannot extract just its time.
  const masked = text.replace(fullDate, (date) => ' '.repeat(date.length));
  const blocked = Array.from(masked.matchAll(numericPair), (match) => ({
    from: match.index,
    to: match.index + match[0].length,
  }));
  for (const engine of new Set([local, en])) {
    for (const result of engine.parse(text, now, { forwardDate: true })) {
      const { start, index, text: phrase } = result;
      const timed = start.isCertain('hour');
      if (!timed && !start.isCertain('day') && !start.isCertain('weekday')) continue;
      if (/^may$/i.test(phrase)) continue;
      const end = index + phrase.length;
      const ambiguous = blocked.some(({ from, to }) => {
        if (index < to && end > from) return true;
        // Chrono sometimes splits a fraction and its adjacent time.
        return timed && !(to <= index ? text.slice(to, index) : text.slice(end, from)).trim();
      });
      if (ambiguous) {
        blocked.push({ from: index, to: end });
        continue;
      }
      if (
        timed &&
        /\d/.test(phrase) &&
        !result.tags().has('result/relativeDateAndTime') &&
        !result.tags().has('parser/ENCasualTimeParser') &&
        !englishCue.test(phrase) &&
        !cues[language]?.test(phrase) &&
        !/\d\s*(?:hours?|minutes?|seconds?)\b/i.test(phrase)
      ) {
        continue;
      }
      const date = start.date();
      const title = [text.slice(0, index).trimEnd(), text.slice(index + phrase.length).trimStart()]
        .filter(Boolean)
        .join(' ')
        .trim();
      return { title, due: timed ? date.toISOString() : dayString(date) };
    }
  }
}
