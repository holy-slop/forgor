import { joinHunks, mergeText, tokenize, type TextHunk } from '../textMerge';

describe('mergeText', () => {
  it('merges non-overlapping word edits', () => {
    expect(mergeText('buy milk', 'buy oat milk', 'buy milk today', 'words').merged).toBe(
      'buy oat milk today',
    );
  });

  it('reports overlapping word edits as a conflict hunk', () => {
    const r = mergeText('a b c', 'a X c', 'a Y c', 'words');
    expect(r.merged).toBeUndefined();
    expect(r.hunks).toEqual([
      { kind: 'ok', text: 'a ' },
      { kind: 'conflict', base: 'b', mine: 'X', cloud: 'Y' },
      { kind: 'ok', text: ' c' },
    ]);
  });

  it('merges line edits on different lines', () => {
    const r = mergeText('1\n2\n3\n', 'one\n2\n3\n', '1\n2\nthree\n', 'lines');
    expect(r.merged).toBe('one\n2\nthree\n');
    expect(r.hunks).toEqual([{ kind: 'ok', text: 'one\n2\nthree\n' }]);
  });

  it('keeps CRLF line endings', () => {
    const r = mergeText('1\r\n2\r\n3\r\n', 'one\r\n2\r\n3\r\n', '1\r\n2\r\nthree\r\n', 'lines');
    expect(r.merged).toBe('one\r\n2\r\nthree\r\n');
  });

  it('treats identical changes on both sides as no conflict', () => {
    const r = mergeText('a b c', 'a X c', 'a X c', 'words');
    expect(r.merged).toBe('a X c');
    expect(r.hunks.every((h) => h.kind === 'ok')).toBe(true);
  });

  it('keeps a deletion against an edit as a conflict with an empty side', () => {
    const r = mergeText('1\n2\n3\n', '1\n3\n', '1\n two\n3\n', 'lines');
    expect(r.merged).toBeUndefined();
    expect(r.hunks).toEqual([
      { kind: 'ok', text: '1\n' },
      { kind: 'conflict', base: '2\n', mine: '', cloud: ' two\n' },
      { kind: 'ok', text: '3\n' },
    ]);
  });

  describe('adjacent but disjoint changes inside one diff3 region', () => {
    it('merges edits on neighbouring lines', () => {
      const r = mergeText('a\nb\nc', 'a\nB\nc', 'a\nb\nC', 'lines');
      expect(r.merged).toBe('a\nB\nC');
      expect(r.hunks).toEqual([{ kind: 'ok', text: 'a\nB\nC' }]);
    });

    it('merges an edit next to a deletion, and a line added before a line the other side changed', () => {
      expect(mergeText('1\n2\n3\n4\n', '1\ntwo\n3\n4\n', '1\n2\n4\n', 'lines').merged).toBe('1\ntwo\n4\n');
      expect(mergeText('1\n2\n3\n', '1\nnew\n2\n3\n', '1\ntwo\n3\n', 'lines').merged).toBe('1\nnew\ntwo\n3\n');
    });

    it('still conflicts on the same line', () => {
      const r = mergeText('a\nb\nc', 'a\nX\nc', 'a\nY\nc', 'lines');
      expect(r.merged).toBeUndefined();
      expect(r.hunks).toContainEqual({ kind: 'conflict', base: 'b\n', mine: 'X\n', cloud: 'Y\n' });
    });

    it('still conflicts on two insertions at the same spot', () => {
      const r = mergeText('a\nc\n', 'a\nb1\nc\n', 'a\nb2\nc\n', 'lines');
      expect(r.merged).toBeUndefined();
      expect(r.hunks).toContainEqual({ kind: 'conflict', base: '', mine: 'b1\n', cloud: 'b2\n' });
    });

    it('still conflicts on overlapping ranges, and on an insertion inside a range the other side changed', () => {
      expect(mergeText('a\nb\nc\nd\n', 'a\nB\nC\nd\n', 'a\nb\nX\nY\n', 'lines').merged).toBeUndefined();
      expect(mergeText('a\nb\nc\n', 'a\nb\nnew\nc\n', 'A\nB\nC\n', 'lines').merged).toBeUndefined();
    });

    it('merges neighbouring words', () => {
      expect(mergeText('Buy milk', 'Get milk', 'Buy', 'words').merged).toBe('Get');
      expect(mergeText('Buy milk', 'Buy oat milk', 'Buy cream', 'words').merged).toBe('Buy oat cream');
      expect(mergeText('one two', 'one  two', 'one three', 'words').merged).toBe('one  three');
    });

    it('still conflicts on the same word and on two words inserted at the same spot', () => {
      expect(mergeText('a b', 'a X', 'a Y', 'words').merged).toBeUndefined();
      expect(mergeText('a c', 'a b1 c', 'a b2 c', 'words').merged).toBeUndefined();
    });

    it.each([
      ['a\nb\n', 'a\nb', 'a\nb\nc\n', 'lines'],
      ['x\n', 'x', 'x\ny\n', 'lines'],
      ['a ', 'a', 'a b', 'words'],
      ['b\nc\n', 'b\nc\nq\n', 'X\nX', 'lines'],
      ['Buy milk ', 'Get milk', 'Buy milk now', 'words'],
    ] as const)('never joins two tokens: %j, mine %j, cloud %j conflicts', (base, mine, cloud, unit) => {
      const r = mergeText(base, mine, cloud, unit);
      expect(r.merged).toBeUndefined();
      expect(r.hunks.some((h) => h.kind === 'conflict')).toBe(true);
      // The parts that did merge still join without gluing tokens.
      const sides = new Set([...tokenize(base, unit), ...tokenize(mine, unit), ...tokenize(cloud, unit)]);
      const ok = r.hunks.flatMap((h) => (h.kind === 'ok' ? tokenize(h.text, unit) : []));
      expect(ok.filter((t) => /\S/.test(t) && !sides.has(t))).toEqual([]);
    });

    it('still merges an edge change the other side leaves room for', () => {
      expect(mergeText('a\nb\n', 'a\nB\n', 'a\nb\nc\n', 'lines').merged).toBe('a\nB\nc\n');
      expect(mergeText('a b', 'A b', 'a b c', 'words').merged).toBe('A b c');
    });
  });

  it('coalesces adjacent ok chunks and emits no empty ok hunks', () => {
    const r = mergeText('', 'x', 'y', 'words');
    expect(r.hunks).toEqual([{ kind: 'conflict', base: '', mine: 'x', cloud: 'y' }]);
    const same = mergeText('a b', 'a b', 'a b', 'words');
    expect(same.hunks).toEqual([{ kind: 'ok', text: 'a b' }]);
    expect(mergeText('', '', '', 'words').hunks).toEqual([]);
    expect(mergeText('', '', '', 'words').merged).toBe('');
  });
});

describe('joinHunks', () => {
  const hunks = mergeText('a b c', 'a X c', 'a Y c', 'words').hunks;
  it('joins words with both as mine, space, cloud', () => {
    expect(joinHunks(hunks, ['both'], 'words')).toBe('a X Y c');
  });
  it('picks mine or cloud', () => {
    expect(joinHunks(hunks, ['mine'], 'words')).toBe('a X c');
    expect(joinHunks(hunks, ['cloud'], 'words')).toBe('a Y c');
  });
  it('joins lines with a newline for both', () => {
    const h = mergeText('1\n2\n3', '1\nA\n3', '1\nB\n3', 'lines').hunks;
    expect(joinHunks(h, ['both'], 'lines')).toBe('1\nA\nB\n3');
    const crlf = mergeText('1\r\n2\r\n3', '1\r\nA\r\n3', '1\r\nB\r\n3', 'lines').hunks;
    expect(joinHunks(crlf, ['both'], 'lines')).toBe('1\r\nA\r\nB\r\n3');
  });
  it('adds one newline when the last line has none', () => {
    const h = mergeText('1\n2', '1\nA', '1\nB', 'lines').hunks;
    expect(joinHunks(h, ['both'], 'lines')).toBe('1\nA\nB');
  });
  it('does not double whitespace for words', () => {
    const h: TextHunk[] = [{ kind: 'conflict', base: '', mine: 'X ', cloud: 'Y' }];
    expect(joinHunks(h, ['both'], 'words')).toBe('X Y');
    const h2: TextHunk[] = [{ kind: 'conflict', base: '', mine: 'X', cloud: ' Y' }];
    expect(joinHunks(h2, ['both'], 'words')).toBe('X Y');
  });
});

describe('tokenize', () => {
  const samples = ['', 'a', '  lead', 'trail  ', ' a  b\tc\n d ', '1\n2\r\n3', '\n\n', 'x\r\n'];
  it.each(samples)('round trips %j', (s) => {
    expect(tokenize(s, 'words').join('')).toBe(s);
    expect(tokenize(s, 'lines').join('')).toBe(s);
  });
  it('splits words keeping whitespace runs and lines keeping endings', () => {
    expect(tokenize('a  b', 'words')).toEqual(['a', '  ', 'b']);
    expect(tokenize('1\r\n2\n3', 'lines')).toEqual(['1\r\n', '2\n', '3']);
    expect(tokenize('', 'words')).toEqual([]);
  });
});
