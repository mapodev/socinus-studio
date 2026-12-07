/**
 * Dekodierung von `verse.tokens_json` (ADR 0004 der Socinus Bible, übernommen aus
 * `packages/schema/src/bible.ts`): `[Abstand, Länge(±), ...Wort-ID-Deltas, 0?, Konfidenz?]`.
 */
export interface VerseToken {
  index: number;
  /** Zeichenindex des Wortanfangs in `text`. */
  start: number;
  /** Zeichenindex hinter dem Wortende. */
  end: number;
  /** Zugeordnete `src_word.id`. */
  srcWordIds: number[];
  /** Konfidenz 0..1 der Zuordnung; null bei getaggten Texten (KJV). */
  confidence: number | null;
  /** Ergänzungswort der KJV-Übersetzer (kursiv). */
  italic: boolean;
}

export function decodeTokens(json: string): VerseToken[] {
  const rows = JSON.parse(json) as number[][];
  const tokens: VerseToken[] = [];
  let cursor = 0;
  let lastWord = 0;
  rows.forEach((row, index) => {
    if (!Array.isArray(row) || row.length < 2) {
      throw new Error(`tokens_json: Token ${index} ohne Abstand/Länge`);
    }
    const gap = row[0] ?? 0;
    const signedLength = row[1] ?? 0;
    const start = cursor + gap;
    const end = start + Math.abs(signedLength);
    const words: number[] = [];
    let confidence: number | null = null;
    for (let i = 2; i < row.length; i += 1) {
      const value = row[i] ?? 0;
      if (value === 0) {
        if (i !== row.length - 2) {
          throw new Error(`tokens_json: Konfidenz-Trenner in Token ${index} nicht vorletzter Eintrag`);
        }
        confidence = (row[i + 1] ?? 0) / 100;
        break;
      }
      lastWord += value > 0 ? value - 1 : value;
      words.push(lastWord);
    }
    tokens.push({ index, start, end, srcWordIds: words, confidence, italic: signedLength < 0 });
    cursor = end;
  });
  return tokens;
}

/** Zerlegt einen Vers in Text- und Wortstücke für die Darstellung. */
export type Segment = { kind: 'text'; text: string } | { kind: 'word'; text: string; token: VerseToken };

export function segmentVerse(text: string, tokens: readonly VerseToken[]): Segment[] {
  const out: Segment[] = [];
  let pos = 0;
  for (const token of tokens) {
    if (token.start > pos) out.push({ kind: 'text', text: text.slice(pos, token.start) });
    out.push({ kind: 'word', text: text.slice(token.start, token.end), token });
    pos = token.end;
  }
  if (pos < text.length) out.push({ kind: 'text', text: text.slice(pos) });
  return out;
}
