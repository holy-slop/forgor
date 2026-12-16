import * as chrono from 'chrono-node';
import { dayString } from './details/dueLogic';

export function parseDatePhrase(text: string, now: Date, locale: string) {
  const language = locale.split(/[-_]/)[0].toLowerCase();
  const parser = chrono[language as keyof typeof chrono];
  const local = parser && typeof parser === 'object' && 'parse' in parser ? parser : chrono.en;
  for (const engine of new Set([local, chrono.en])) {
    for (const result of engine.parse(text, now, { forwardDate: true })) {
      const { start, index, text: phrase } = result;
      const timed = start.isCertain('hour');
      if (!timed && !start.isCertain('day') && !start.isCertain('weekday')) continue;
      if (/^may$/i.test(phrase)) continue;
      const date = start.date();
      const title = [text.slice(0, index).trimEnd(), text.slice(index + phrase.length).trimStart()]
        .filter(Boolean)
        .join(' ')
        .trim();
      return { title, due: timed ? date.toISOString() : dayString(date) };
    }
  }
}
