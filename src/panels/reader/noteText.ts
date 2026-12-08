/**
 * Splits note and heading text into parts: recognised Bible references (`refs_json`:
 * `[{s, e, from, to}]`, canon IDs) and italics (`spans_json`: `[[s, e, "i"]]`).
 */
export interface NoteRef {
  s: number;
  e: number;
  from: number;
  to: number;
}

export interface NotePart {
  text: string;
  ref: { from: number; to: number } | null;
  italic: boolean;
}

function parseJson<T>(json: string | null | undefined): T[] {
  if (!json) return [];
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

export function parseNoteRefs(json: string | null | undefined): NoteRef[] {
  return parseJson<NoteRef>(json).filter((r) => Number.isInteger(r.s) && Number.isInteger(r.e) && r.e > r.s);
}

export function noteParts(text: string, refsJson: string | null | undefined, spansJson?: string | null): NotePart[] {
  const refs = parseNoteRefs(refsJson);
  const italics = parseJson<[number, number, string]>(spansJson).filter((s) => Array.isArray(s) && s[2] === 'i');
  const cuts = new Set<number>([0, text.length]);
  for (const r of refs) (cuts.add(Math.min(r.s, text.length)), cuts.add(Math.min(r.e, text.length)));
  for (const [s, e] of italics) (cuts.add(Math.min(s, text.length)), cuts.add(Math.min(e, text.length)));
  const points = [...cuts].sort((a, b) => a - b);
  const out: NotePart[] = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i]!;
    const b = points[i + 1]!;
    if (a === b) continue;
    const r = refs.find((x) => x.s <= a && b <= x.e);
    out.push({
      text: text.slice(a, b),
      ref: r ? { from: r.from, to: r.to } : null,
      italic: italics.some(([s, e]) => s <= a && b <= e),
    });
  }
  return out;
}
