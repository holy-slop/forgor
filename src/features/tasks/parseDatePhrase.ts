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
export function parseDatePhrase(text: string, now: Date, locale: string) {
  const language = locale.split(/[-_]/)[0].toLowerCase();
  const local = /^en[-_]GB/i.test(locale) ? en.GB : (parsers[language] ?? en);
  for (const engine of new Set([local, en])) {
    for (const result of engine.parse(text, now, { forwardDate: true })) {
      const { start, index, text: phrase } = result;
      const timed = start.isCertain('hour');
      if (!timed && !start.isCertain('day') && !start.isCertain('weekday')) continue;
      if (/^may$/i.test(phrase)) continue;
      // Chrono can merge a fraction with a time on either side. Require a
      // date cue immediately before short numeric dates, leaving HH:mm intact.
      const pair = /(?:^|\s)(\d{1,2}\s*[/.–-]\s*\d{1,2})(?!\d|\s*[/.-]\s*\d)/.exec(phrase);
      if (pair) {
        const offset = pair.index + pair[0].length - pair[1].length;
        if (!/\b(on|by|at|due)\s+$/i.test(text.slice(0, index + offset))) continue;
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
