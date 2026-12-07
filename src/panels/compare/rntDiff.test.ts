import { describe, expect, it } from 'vitest';
import { buildTokens, diffTokens, lexeme, sameLexeme } from './rntDiff';

/** Tokens like `tokens_json` for every letter run, without word IDs. */
function plainTokens(text: string): string {
  const rows: number[][] = [];
  let pos = 0;
  for (const m of text.matchAll(/[\p{L}]+/gu)) {
    rows.push([m.index - pos, m[0].length]);
    pos = m.index + m[0].length;
  }
  return JSON.stringify(rows);
}

describe('lexeme', () => {
  it('old and modern spelling coincide', () => {
    expect(lexeme('vnd')).toBe(lexeme('und'));
    expect(lexeme('thun')).toBe(lexeme('tun'));
    expect(sameLexeme(lexeme('Johanne'), lexeme('Johannes'))).toBe(true);
    // Long words differing in one letter count as the same word (as in the app).
    expect(sameLexeme(lexeme('güldene'), lexeme('goldene'))).toBe(true);
    expect(sameLexeme(lexeme('Rede'), lexeme('Wort'))).toBe(false);
  });
});

describe('diffTokens', () => {
  it('John 1:1: Rede vs Wort differ, word order and function words do not', () => {
    const rntText = 'Im Anfang war die Rede, und die Rede war bei Gott, und die Rede war ein Gott.';
    const lutText = 'Im Anfang war das Wort, und das Wort war bei Gott, und Gott war das Wort.';
    const rnt = buildTokens([{ key: 'r1', text: rntText, tokensJson: plainTokens(rntText), aligns: [] }]);
    const lut = buildTokens([{ key: 'l1', text: lutText, tokensJson: plainTokens(lutText), aligns: [] }]);
    const d = diffTokens(rnt, lut);
    const forms = (ids: Set<string>, toks: typeof rnt) => toks.filter((t) => ids.has(t.id)).map((t) => t.form);
    expect(forms(d.a, rnt)).toEqual(['Rede', 'Rede', 'Rede']);
    expect(forms(d.b, lut)).toEqual(['Wort', 'Wort', 'Wort']);
  });

  it('pairs at the same source word first', () => {
    const a = buildTokens([{ key: 'a', text: 'Herr Herr', tokensJson: '[[0,4],[1,4]]', aligns: [[0, 1], [1, 2]] }]);
    const b = buildTokens([{ key: 'b', text: 'Herr Gott', tokensJson: '[[0,4],[1,4]]', aligns: [[0, 2], [1, 1]] }]);
    const d = diffTokens(a, b);
    expect([...d.a]).toEqual(['a:0']);
    expect([...d.b]).toEqual(['b:1']);
  });
});
