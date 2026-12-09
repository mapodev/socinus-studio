/**
 * Loads the verses of the Copy Bible Verses dialog.
 *
 * - Free editions: `passage_text` (free editions only, at most 200 verses per call), one call per
 *   chapter piece; optional section headings from `slides_headings`. A copy holds at most
 *   `MAX_CHAPTERS` chapters / `MAX_VERSES` verses (`passages.ts`).
 * - The Racovian NT (protected): only through `user_export_quotes` (guard, export rule v2), one
 *   anchor per verse, at most `MAX_PROTECTED_VERSES` per copy. The guard is asked only when the
 *   user copies (`forCopy`), never for the live preview, so previews do not use up the export
 *   limits; the preview shows the text of the last copy of the same passage, else a placeholder.
 */
import { api, userApi, type Anchor, type ExportedQuote, type HeadingRow, type PassageText as ApiPassageText, type VersionInfo } from '../../ipc/api';
import { fromCanonId, kjvVerseCount } from '../../core/bibleref';
import type { EditionText, FVerse, PassageText } from './format';
import { chapterPieces, MAX_PROTECTED_VERSES, overLimit, verseIds, type Range } from './passages';

/** The one protected edition the guard path serves (`export_quotes_in` locates RNT verses). */
export const PROTECTED_EDITION = 'RNT1630';

/** Editions offered: free full Bibles (not modules, not the LXX files) and the Racovian NT. */
export function copyableEditions(versions: readonly VersionInfo[]): VersionInfo[] {
  return versions.filter((v) => (v.protected ? v.code === PROTECTED_EDITION : !v.module && !v.code.startsWith('M_LXX')));
}

/** Edition to start with when none is chosen: a free one in the interface language, else the first free one. */
export function defaultEdition(editions: readonly VersionInfo[], uiLang: string): VersionInfo | undefined {
  const free = editions.filter((v) => !v.protected);
  return free.find((v) => v.lang === uiLang) ?? free[0] ?? editions[0];
}

export interface LoadIo {
  passageText: (versions: string[], canonFrom: number, canonTo: number) => Promise<ApiPassageText[]>;
  headings: (version: string, book: number, chapterFrom: number, chapterTo: number) => Promise<HeadingRow[]>;
  exportQuotes: (anchors: Anchor[]) => Promise<ExportedQuote[]>;
}

const defaultIo: LoadIo = {
  passageText: (v, f, t) => api.passageText(v, f, t),
  headings: (v, b, f, t) => api.slidesHeadings(v, b, f, t),
  exportQuotes: (a) => userApi.exportQuotes(a),
};

export interface Loaded {
  passages: PassageText[];
  /** The guard (or the per-copy cap) shortened the protected text. */
  truncated: boolean;
  /** A protected edition is shown as a placeholder (its text comes on copy). */
  pending: boolean;
  /** Some asked verses do not exist in the protected edition (not withheld, simply absent). */
  missing: boolean;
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

interface Granted {
  verses: Map<number, FVerse>;
  truncated: boolean;
  missing: boolean;
}
/**
 * Protected text of the last copy, by passage key, so the open dialog's preview may show what was
 * granted. Cleared when the dialog closes (`clearGrantedCache`).
 */
const grantedCache = new Map<string, Granted>();

function rangesKey(ranges: readonly Range[]): string {
  return ranges.map((r) => `${r.from}-${r.to}`).join(';');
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

/** One guarded export for all protected verses of the copy. */
async function loadProtected(io: LoadIo, ranges: readonly Range[]): Promise<Granted> {
  const { ids, cut } = verseIds(ranges, MAX_PROTECTED_VERSES);
  const anchors: Anchor[] = ids.map((id) => ({ type: 'bible', version: PROTECTED_EDITION, canonFrom: id, canonTo: id }));
  const quotes = await io.exportQuotes(anchors);
  const verses = new Map<number, FVerse>();
  let withheld = false;
  let missing = false;
  quotes.forEach((q, i) => {
    const id = ids[i]!;
    if (q.text == null) {
      // `export_quotes_in` names the bare edition code when the verse is not in the edition at all;
      // a located verse the guard did not grant carries the edition title as citation.
      if (q.citation === PROTECTED_EDITION) missing = true;
      else withheld = true;
      return;
    }
    const { chapter, verse } = fromCanonId(id);
    verses.set(id, { canonId: id, chapter, verse, text: q.text.replace(/\s*…$/, '') });
    if (q.truncated) withheld = true;
  });
  return { verses, truncated: cut || withheld, missing };
}

/**
 * Verses of `ranges` in `editions` (in this order). `forCopy`: the protected edition is fetched
 * through the guard; otherwise it is a placeholder (or the text of the last copy).
 */
export async function loadPassages(
  ranges: readonly Range[],
  editions: readonly VersionInfo[],
  opts: { headings: boolean; forCopy: boolean; placeholder: string; maxChars?: number },
  io: LoadIo = defaultIo,
): Promise<Loaded> {
  const free = editions.filter((e) => !e.protected).map((e) => e.code);
  const guarded = editions.some((e) => e.protected && e.code === PROTECTED_EDITION);
  if (free.length > 0 && overLimit(ranges)) throw new LimitError();
  // Free text first: a copy that is too long anyway must not spend the guard's export budget.
  const freeTexts: Map<string, FVerse[]>[] = [];
  for (const r of ranges) freeTexts.push(await loadFree(io, free, r, opts.headings));
  let granted: Granted | null = null;
  const key = rangesKey(ranges);
  if (guarded) {
    if (opts.forCopy) {
      if (opts.maxChars !== undefined) {
        const chars = freeTexts.reduce((n, m) => n + [...m.values()].flat().reduce((k, v) => k + v.text.length + 4, 0), 0);
        if (chars > opts.maxChars) throw new TooLongError(chars);
      }
      granted = await loadProtected(io, ranges);
      grantedCache.clear();
      grantedCache.set(key, granted);
    } else {
      granted = grantedCache.get(key) ?? null;
    }
  }
  const passages: PassageText[] = [];
  ranges.forEach((r, i) => {
    const freeText = freeTexts[i]!;
    const eds: EditionText[] = editions
      .filter((e) => !e.protected || e.code === PROTECTED_EDITION)
      .map((e) => {
        if (!e.protected) return { code: e.code, title: e.title, lang: e.lang, verses: freeText.get(e.code) ?? [] };
        if (!granted) return { code: e.code, title: e.title, lang: e.lang, verses: [], placeholder: opts.placeholder };
        const verses = [...granted.verses.values()].filter((v) => v.canonId >= r.from && v.canonId <= r.to);
        return { code: e.code, title: e.title, lang: e.lang, verses };
      });
    passages.push({ range: r, editions: eds });
  });
  return { passages, truncated: granted?.truncated ?? false, pending: guarded && !granted, missing: granted?.missing ?? false };
}

/** Forgets granted protected text (the dialog closes; tests). */
export function clearGrantedCache(): void {
  grantedCache.clear();
}
