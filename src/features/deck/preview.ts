// Read-only Markdown preview. Keep code literal and consume link destinations as a unit.
function destinationEnd(line: string, start: number) {
  let depth = 0;
  for (let i = start; i < line.length; i++) {
    if (line[i] === '\\') i++;
    else if (line[i] === '(') depth++;
    else if (line[i] === ')' && --depth === 0) return i + 1;
  }
  return -1;
}

function inline(line: string, refs: Set<string>) {
  const code: string[] = [];
  let plain = '';
  for (let i = 0; i < line.length;) {
    if (line[i] === '\\' && i + 1 < line.length) {
      plain += line[i + 1];
      i += 2;
      continue;
    }
    if (line[i] === '`') {
      let j = i + 1;
      while (line[j] === '`') j++;
      const end = line.indexOf(line.slice(i, j), j);
      if (end >= 0) {
        plain += '\0';
        code.push(line.slice(j, end));
        i = end + j - i;
        continue;
      }
    }
    const start = line[i] === '!' ? i + 1 : i;
    if (line[start] === '[') {
      const close = line.indexOf(']', start + 1);
      if (close >= 0) {
        const label = line.slice(start + 1, close);
        const next = close + 1;
        let end = -1;
        if (line[next] === '(') end = destinationEnd(line, next);
        else if (line[next] === '[') {
          const last = line.indexOf(']', next + 1);
          if (last >= 0 && refs.has((line.slice(next + 1, last) || label).toLowerCase())) end = last + 1;
        } else if (refs.has(label.toLowerCase())) end = next;
        if (end > 0) {
          plain += label;
          i = end;
          continue;
        }
      }
    }
    plain += line[i++];
  }
  let index = 0;
  return plain.replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/(\*{1,3}|~~)(.+?)\1/g, '$2')
    .replace(/\b(_{1,2})(.+?)\1\b/g, '$2')
    .replace(/\0/g, () => code[index++] ?? '');
}

const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim());

export function preview(markdown: string) {
  const refs = new Set<string>();
  const lines: { text: string; literal: boolean }[] = [];
  let fence = '';
  for (const text of markdown.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(text)?.[1];
    if (marker && (!fence || marker.startsWith(fence))) {
      fence = fence ? '' : marker;
      continue;
    }
    const definition = !fence && /^ {0,3}\[([^\]]+)\]:\s*\S/.exec(text);
    if (definition) refs.add(definition[1].toLowerCase());
    else lines.push({ text, literal: !!fence });
  }

  const result: string[] = [];
  let table = false;
  for (const [i, { text, literal }] of lines.entries()) {
    if (literal) {
      table = false;
      result.push(text);
      continue;
    }
    const divider = lines[i + 1];
    if (text.includes('|') && divider && !divider.literal && divider.text.includes('|')
      && cells(divider.text).every(cell => /^:?-+:?$/.test(cell))) table = true;
    if (!text.includes('|')) table = false;
    if (table && cells(text).every(cell => /^:?-+:?$/.test(cell))) continue;
    const body = table ? cells(text).join(' ') : text.trim()
      .replace(/^(?:>\s*)+/, '')
      .replace(/^#{1,6}\s+(.+?)(?:\s+#+)?$/, '$1')
      .replace(/^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, '');
    result.push(inline(body, refs));
  }
  return result.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function shortPreview(markdown: string, limit = 240) {
  const text = preview(markdown).replace(/\s+/g, ' ');
  if (text.length <= limit) return text;
  const boundary = text.lastIndexOf(' ', limit - 1);
  return boundary < 0 ? '…' : text.slice(0, boundary) + '…';
}
