/**
 * Loads the verses of the Copy Bible Verses dialog.
 *
 * - Free editions: `passage_text` (free editions only, at most 200 verses per call), one call per
 *   chapter piece; optional section headings from `slides_headings`. A copy holds at most
 *   `MAX_CHAPTERS` chapters / `MAX_VERSES` verses (`passages.ts`).
 * - The Racovian NT 1630 is a free edition like the others (owner decision 2026-12-14, ADR 0010).
 */
import { api, type HeadingRow, type PassageText as ApiPassageText, type VersionInfo } from '../../ipc/api';
import { fromCanonId, kjvVerseCount } from '../../core/bibleref';
import type { EditionText, FVerse, PassageText } from './format';
import { chapterPieces, overLimit, type Range } from './passages';

/** Editions offered: free full Bibles (not modules, not the LXX files), RNT 1630 included. */
export function copyableEditions(versions: readonly VersionInfo[]): VersionInfo[] {
  return versions.filter((v) => !v.protected && !v.module && !v.code.startsWith('M_LXX'));
}

/** Edition to start with when none is chosen: a free one in the interface language, else the first free one. */
export function defaultEdition(editions: readonly VersionInfo[], uiLang: string): VersionInfo | undefined {
  const free = editions.filter((v) => !v.protected);
  return free.find((v) => v.lang === uiLang) ?? free[0] ?? editions[0];
}

export interface LoadIo {
  passageText: (versions: string[], canonFrom: number, canonTo: number) => Promise<ApiPassageText[]>;
  headings: (version: string, book: number, chapterFrom: number, chapterTo: number) => Promise<HeadingRow[]>;
}

const defaultIo: LoadIo = {
  passageText: (v, f, t) => api.passageText(v, f, t),
  headings: (v, b, f, t) => api.slidesHeadings(v, b, f, t),
};

export interface Loaded {
  passages: PassageText[];
}

export class LimitError extends Error {
  constructor() {
    super('copy limit');
  }
}

/** The free text alone is already too long for the clipboard: the guard is not asked. */
export class TooLongError extends Error {
  constructor(readonly chars: number) {
    super('too long');
  }
}

/** Section headings by local "chapter:verse" (several joined). */
async function headingMap(io: LoadIo, code: string, r: Range): Promise<Map<string, string>> {
  const a = fromCanonId(r.from);
  const b = fromCanonId(r.to);
  const rows = await io.headings(code, a.book, a.chapter, b.chapter).catch(() => [] as HeadingRow[]);
  const out = new Map<string, string>();
  for (const h of rows) {
    const key = `${h.chapter}:${h.verse}`;
    out.set(key, out.has(key) ? `${out.get(key)} · ${h.text}` : h.text);
  }
  return out;
}

/**
 * Canon bounds asked for a chapter piece: a piece reaching the chapter's start or end (KJV
 * counting) also takes the slots beyond it (verse 0, verses after the KJV count), which some
 * editions fill; otherwise those verses would be dropped silently.
 */
export function fetchBounds(piece: Range): [number, number] {
  const { book, chapter, verse: first } = fromCanonId(piece.from);
  const last = piece.to % 1000;
  const base = book * 1_000_000 + chapter * 1_000;
  return [first === 1 ? base : piece.from, last === kjvVerseCount(book, chapter) ? base + 999 : piece.to];
}

async function loadFree(io: LoadIo, codes: string[], r: Range, headings: boolean): Promise<Map<string, FVerse[]>> {
  const out = new Map<string, FVerse[]>(codes.map((c) => [c, []]));
  if (codes.length === 0) return out;
  for (const piece of chapterPieces(r)) {
    const texts = await io.passageText(codes, ...fetchBounds(piece));
    for (const t of texts) {
      out.get(t.version)?.push(...t.verses.map((v) => ({ canonId: v.canonId, chapter: v.chapter, verse: v.verse, text: v.text })));
    }
  }
  if (headings) {
    for (const code of codes) {
      const map = await headingMap(io, code, r);
      if (map.size === 0) continue;
      for (const v of out.get(code)!) v.heading = map.get(`${v.chapter}:${v.verse}`) ?? null;
    }
  }
  return out;
}

/** Verses of `ranges` in `editions` (in this order). */
export async function loadPassages(
  ranges: readonly Range[],
  editions: readonly VersionInfo[],
  opts: { headings: boolean; maxChars?: number },
  io: LoadIo = defaultIo,
): Promise<Loaded> {
  const codes = editions.map((e) => e.code);
  if (codes.length > 0 && overLimit(ranges)) throw new LimitError();
  const texts: Map<string, FVerse[]>[] = [];
  for (const r of ranges) texts.push(await loadFree(io, codes, r, opts.headings));
  if (opts.maxChars !== undefined) {
    const chars = texts.reduce((n, m) => n + [...m.values()].flat().reduce((k, v) => k + v.text.length + 4, 0), 0);
    if (chars > opts.maxChars) throw new TooLongError(chars);
  }
  const passages: PassageText[] = ranges.map((r, i) => ({
    range: r,
    editions: editions.map((e): EditionText => ({ code: e.code, title: e.title, lang: e.lang, verses: texts[i]!.get(e.code) ?? [] })),
  }));
  return { passages };
}
