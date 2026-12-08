/**
 * Deck generators („Präsentation aus …“): pure functions that turn loaded material into slides.
 * Loading lives in `gather.ts`; everything here is deterministic and tested.
 *
 * Sources: a verse range, a verse list, a search result, a dispute dossier, a topic path (a group
 * of dossiers), a word study, a passage guide and a comparison of editions. Every generator
 * - splits long verses at the theme's limit (`ctx.maxChars`),
 * - fills speaker notes (reference, edition, context heading, cross references) that stay editable,
 * - takes work quotes only as references (text comes later through the export guard) and keeps
 *   them inside the guard's limits (`planQuotes`, `fitToGuard`), so an exported PDF loses nothing.
 */
import { formatReference, type Lang } from '../../core/bibleref';
import {
  closingSlide,
  formatRange,
  quoteSlide,
  randomId,
  sectionSlide,
  titleSlide,
  verseSlides,
  wordSlide,
  type CompareColumn,
  type CompareSlide,
  type NewId,
  type OutlineSlide,
  type PassageInput,
  type PassageVerse,
  type Slide,
  type VerseSlide,
  type WordInput,
} from './deck';

/** Most work quotes in one generated deck. */
export const MAX_DECK_QUOTES = 6;
/** Longest work quote on one generated slide (characters). */
export const QUOTE_WINDOW = 420;
/** Guard limits (src-tauri/src/guard/policy.rs, export rule v2): characters of work quotes per section and action. */
export const GUARD_QUOTE_CHARS = 1200;
/** Guard limits: verses and characters of the Racovian NT per chapter and action. */
export const GUARD_RNT_VERSES = 12;
export const GUARD_RNT_CHARS = 1500;
/** Guard limits: distinct frames (RNT chapters, work sections) and protected characters per action. */
export const GUARD_MAX_FRAMES = 40;
export const GUARD_TOTAL_CHARS = 30_000;
/** Most verse slides taken from a search result or a concordance. */
export const MAX_LIST_VERSES = 20;
/** Most cross references in notes per verse and on a cross-reference slide. */
const NOTE_XREFS = 5;
const SLIDE_XREFS = 6;

export interface GenLabels {
  outline: string;
  crossRefs: string;
  context: string;
  readAgain: string;
  question: string;
  socinians: string;
  keyWords: string;
  keyVerses: string;
  comparison: string;
  renderings: string;
  /** „{n}× in {v} Versen“ */
  occurrences: string;
  /** „Suche: {q}“ */
  search: string;
  /** „{n} Treffer, die ersten {k}“ */
  hits: string;
  dossier: string;
  topicPath: string;
  wordStudy: string;
  guide: string;
}

export interface GenContext {
  lang: Lang;
  labels: GenLabels;
  /** Theme limit for splitting verses. */
  maxChars: number;
  /** Link on the closing slide (may be empty). */
  closingUrl: string;
  newId?: NewId;
}

/** A cross reference of a verse: source verse and target range (canon IDs). */
export interface XrefInput {
  sourceCanon: number;
  targetFrom: number;
  targetTo: number;
}

/** A work passage chosen for a quote: offsets only, never text. */
export interface QuoteInput {
  workId: number;
  blockId: number;
  sectionId: number;
  start: number;
  end: number;
  author: string;
  workTitle: string;
  sectionTitle: string;
}

function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ''));
}

function refOf(from: number, to: number, lang: Lang): string {
  return formatReference(from, to === from ? undefined : to, lang, 'short').replace(/(\d)-(\d)/g, '$1–$2');
}

// -------------------------------------------------------------------------------------------------
// Speaker notes
// -------------------------------------------------------------------------------------------------

/** Notes of a verse slide: reference and edition, context heading, cross references. */
export function verseNotes(reference: string, edition: string, context: string, xrefs: readonly string[], labels: GenLabels): string {
  const lines = [[reference, edition].filter(Boolean).join(' · ')];
  if (context) lines.push(`${labels.context}: ${context}`);
  if (xrefs.length > 0) lines.push(`${labels.crossRefs}: ${xrefs.join('; ')}`);
  return lines.join('\n');
}

/** The level-1 heading in force at each verse of a passage (by `chapter:verse`). */
export function headingAt(p: PassageInput): Map<string, string> {
  const out = new Map<string, string>();
  const heads = [...(p.headings ?? [])].filter((h) => h.level === 1).sort((a, b) => a.chapter - b.chapter || a.verse - b.verse);
  let current = '';
  let i = 0;
  for (const v of p.verses) {
    while (i < heads.length) {
      const h = heads[i]!;
      if (h.chapter < v.chapter || (h.chapter === v.chapter && h.verse <= v.verse)) {
        current = h.text;
        i++;
      } else break;
    }
    out.set(`${v.chapter}:${v.verse}`, current);
  }
  return out;
}

/** Fills empty notes of verse slides from the passage (headings) and cross references. */
export function fillVerseNotes(slides: Slide[], passages: readonly PassageInput[], xrefs: readonly XrefInput[], ctx: GenContext): Slide[] {
  const byCanon = new Map<number, string[]>();
  for (const x of xrefs) {
    const list = byCanon.get(x.sourceCanon) ?? [];
    const r = refOf(x.targetFrom, x.targetTo, ctx.lang);
    if (list.length < NOTE_XREFS && !list.includes(r)) list.push(r);
    byCanon.set(x.sourceCanon, list);
  }
  const heads = new Map<string, string>();
  for (const p of passages) for (const [k, v] of headingAt(p)) heads.set(`${p.version}:${k}`, v);
  return slides.map((s) => {
    if (s.kind !== 'verse' || s.notes) return s;
    const canon = s.source.canonIds[0] ?? 0;
    const context = heads.get(`${s.source.version}:${s.source.chapter}:${s.source.verse}`) ?? '';
    const part = s.part ? ` (${s.part.index}/${s.part.count})` : '';
    return { ...s, notes: verseNotes(`${s.reference}${part}`, s.edition, context, byCanon.get(canon) ?? [], ctx.labels) };
  });
}

// -------------------------------------------------------------------------------------------------
// Guard planning
// -------------------------------------------------------------------------------------------------

/**
 * Work quotes for one deck, as the export guard allows them in one action: at most
 * `MAX_DECK_QUOTES`, each at most `QUOTE_WINDOW` characters, per section together at most
 * `GUARD_QUOTE_CHARS`, from at most `GUARD_MAX_FRAMES` sections and `GUARD_TOTAL_CHARS` in all.
 */
export function planQuotes(candidates: readonly QuoteInput[], max = MAX_DECK_QUOTES): QuoteInput[] {
  const out: QuoteInput[] = [];
  const perSection = new Map<string, number>();
  let total = 0;
  const seen = new Set<string>();
  for (const c of candidates) {
    if (out.length >= max) break;
    const key = `${c.blockId}:${c.start}`;
    if (seen.has(key)) continue;
    const section = `${c.workId}:${c.sectionId}`;
    const used = perSection.get(section);
    if (used === undefined && perSection.size >= GUARD_MAX_FRAMES) continue;
    const end = Math.min(c.end, c.start + QUOTE_WINDOW);
    const len = Math.max(0, end - c.start);
    if (len === 0 || (used ?? 0) + len > GUARD_QUOTE_CHARS || total + len > GUARD_TOTAL_CHARS) continue;
    seen.add(key);
    perSection.set(section, (used ?? 0) + len);
    total += len;
    out.push({ ...c, end });
  }
  return out;
}

/** The protected frame of a source: one RNT chapter or one work section (as in the guard). */
type Frame = string;

/**
 * Removes what the export guard would drop in one action, mirroring `guard::policy::evaluate`
 * (export rule v2): protected material from at most `GUARD_MAX_FRAMES` frames (RNT chapters, work
 * sections), per chapter at most `GUARD_RNT_VERSES` verses / `GUARD_RNT_CHARS` characters, per
 * section at most `GUARD_QUOTE_CHARS` characters, at most `GUARD_TOTAL_CHARS` in all. (The guard's
 * share cap per work needs the work's length and is left to the guard.) Protected comparison
 * columns beyond the limits are removed, the free columns stay. `sectionOf` gives the section of a
 * quote block (from the loader).
 */
export function fitToGuard(slides: readonly Slide[], sectionOf: (workId: number, blockId: number) => number | undefined): Slide[] {
  const frames = new Map<Frame, { verses: number; chars: number }>();
  let total = 0;
  const seenVerses = new Set<string>();
  /** Takes `len` characters (and `verses` verses) into frame `f` if every limit allows it. */
  const take = (f: Frame, len: number, verses: number, maxVerses: number, maxChars: number): boolean => {
    const used = frames.get(f);
    if (!used && frames.size >= GUARD_MAX_FRAMES) return false;
    const u = used ?? { verses: 0, chars: 0 };
    if (u.verses + verses > maxVerses || u.chars + len > maxChars || total + len > GUARD_TOTAL_CHARS) return false;
    frames.set(f, { verses: u.verses + verses, chars: u.chars + len });
    total += len;
    return true;
  };
  const takeVerse = (version: string, canon: number, len: number): boolean => {
    const key = `${version}:${canon}`;
    if (seenVerses.has(key)) return true;
    if (!take(`bible:${Math.floor(canon / 1000)}`, len, 1, GUARD_RNT_VERSES, GUARD_RNT_CHARS)) return false;
    seenVerses.add(key);
    return true;
  };
  const out: Slide[] = [];
  for (const s of slides) {
    if (s.kind === 'verse' && s.protected) {
      const canon = s.source.canonIds[0] ?? 0;
      if (takeVerse(s.source.version, canon, s.text.length)) out.push(s);
    } else if (s.kind === 'compare') {
      const columns = s.columns.filter((c) => !c.protected || takeVerse(c.version, c.source.canonIds[0] ?? 0, c.text.length));
      if (columns.length > 0) out.push(columns.length === s.columns.length ? s : { ...s, columns });
    } else if (s.kind === 'quote') {
      const f = `work:${s.quote.workId}:${sectionOf(s.quote.workId, s.quote.blockId) ?? -1}`;
      const len = Math.max(0, (s.quote.end ?? 0) - (s.quote.start ?? 0));
      if (s.quote.end !== null && take(f, len, 0, Infinity, GUARD_QUOTE_CHARS)) out.push(s);
    } else {
      out.push(s);
    }
  }
  return out;
}

// -------------------------------------------------------------------------------------------------
// Building blocks
// -------------------------------------------------------------------------------------------------

function idOf(ctx: GenContext): NewId {
  return ctx.newId ?? randomId;
}

function withLimits(p: PassageInput, ctx: GenContext, quiet: boolean): PassageInput {
  return { ...p, maxChars: ctx.maxChars, quiet };
}

function outline(title: string, items: string[], ctx: GenContext, numbered = true): OutlineSlide {
  return { id: idOf(ctx)(), kind: 'outline', notes: '', title, items, active: null, numbered };
}

function xrefSlide(xrefs: readonly XrefInput[], ctx: GenContext): OutlineSlide | null {
  const refs: string[] = [];
  for (const x of xrefs) {
    const r = refOf(x.targetFrom, x.targetTo, ctx.lang);
    if (!refs.includes(r)) refs.push(r);
    if (refs.length >= SLIDE_XREFS) break;
  }
  return refs.length > 0 ? outline(ctx.labels.crossRefs, refs, ctx, false) : null;
}

function quoteSlides(quotes: readonly QuoteInput[], ctx: GenContext): Slide[] {
  return planQuotes(quotes).map((q) => {
    const s = quoteSlide({ workId: q.workId, blockId: q.blockId, start: q.start, end: q.end }, q.author, q.workTitle, idOf(ctx));
    return { ...s, notes: [q.author, q.workTitle, q.sectionTitle].filter(Boolean).join(' · ') };
  });
}

function closing(refs: readonly string[], ctx: GenContext): Slide {
  const lines = refs.slice(0, 6).join('\n');
  return closingSlide(ctx.labels.readAgain, lines, ctx.closingUrl, idOf(ctx));
}

function passageRef(p: PassageInput, style: 'short' | 'long' = 'short'): string {
  return formatRange(p.range, p.lang, style);
}

// -------------------------------------------------------------------------------------------------
// Generators
// -------------------------------------------------------------------------------------------------

/**
 * A verse range: title, outline from the edition's headings (two or more), quiet reading slides
 * (verse+reference slides for one or two verses), cross references and a closing slide.
 */
export function deckFromRange(p: PassageInput, xrefs: readonly XrefInput[], ctx: GenContext): Slide[] {
  const newId = idOf(ctx);
  const quiet = p.verses.length > 2;
  const input = withLimits(p, ctx, quiet);
  const heads = (p.headings ?? []).filter((h) => h.level === 1);
  const seen = new Set<string>();
  const sections = heads.filter((h) => {
    const k = `${h.chapter}:${h.verse}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const title = titleSlide(passageRef(p, 'long'), p.edition, newId);
  title.notes = verseNotes(passageRef(p), p.edition, '', [], ctx.labels);
  const out: Slide[] = [title];
  if (sections.length >= 2) {
    const items = sections.map((h) => h.text);
    out.push(outline(ctx.labels.outline, items, ctx));
    let next = 0;
    for (const v of p.verses) {
      const h = sections[next];
      if (h && h.chapter === v.chapter && h.verse === v.verse) {
        out.push({ ...outline(ctx.labels.outline, items, ctx), active: next });
        next++;
      }
      out.push(...verseSlides({ ...input, verses: [v] }, newId));
    }
  } else {
    out.push(...verseSlides(input, newId));
  }
  const x = xrefSlide(xrefs, ctx);
  if (x) out.push(x);
  out.push(closing([passageRef(p)], ctx));
  return fillVerseNotes(out, [p], xrefs, ctx);
}

/** A verse list (collection, selection of separate verses): one title, verse+reference slides. */
export function deckFromVerseList(title: string, passages: readonly PassageInput[], xrefs: readonly XrefInput[], ctx: GenContext): Slide[] {
  const newId = idOf(ctx);
  const editions = [...new Set(passages.map((p) => p.edition))];
  const refs = passages.map((p) => passageRef(p));
  const head = titleSlide(title || refs.join(' · '), editions.join(' · '), newId);
  head.notes = refs.join('; ');
  const out: Slide[] = [head, ...passages.flatMap((p) => verseSlides(withLimits(p, ctx, false), newId))];
  out.push(closing(refs, ctx));
  return fillVerseNotes(out, passages, xrefs, ctx);
}

/** A search or concept result: title with the query, the first hits as verse slides. */
export function deckFromSearch(query: string, total: number, passages: readonly PassageInput[], xrefs: readonly XrefInput[], ctx: GenContext): Slide[] {
  const taken = passages.slice(0, MAX_LIST_VERSES);
  const slides = deckFromVerseList(fill(ctx.labels.search, { q: query }), taken, xrefs, ctx);
  const head = slides[0];
  if (head?.kind === 'title') head.subtitle = fill(ctx.labels.hits, { n: total, k: taken.length });
  return slides;
}

export interface DossierInput {
  title: string;
  label: string;
  groupTitle: string;
  question: string;
  passage: PassageInput | null;
  /** The passage in two or three free editions (one row per verse). */
  compare: CompareRow[];
  quotes: QuoteInput[];
  xrefs: XrefInput[];
}

/**
 * A dispute dossier: title, the question, the passage, its wording in other editions, what the
 * Socinian works say (bounded quotes), cross references, closing slide.
 */
export function deckFromDossier(d: DossierInput, ctx: GenContext): Slide[] {
  const newId = idOf(ctx);
  const head = titleSlide(d.title, [d.label, ctx.labels.dossier].filter(Boolean).join(' · '), newId);
  head.notes = [d.groupTitle, d.question].filter(Boolean).join('\n');
  const out: Slide[] = [head, sectionSlide('', ctx.labels.question, d.question, newId)];
  if (d.passage) out.push(...verseSlides(withLimits(d.passage, ctx, false), newId));
  out.push(...compareSlides(d.compare, ctx).slice(0, 3));
  const quotes = quoteSlides(d.quotes, ctx);
  if (quotes.length > 0) out.push(sectionSlide('', ctx.labels.socinians, '', newId), ...quotes);
  const x = xrefSlide(d.xrefs, ctx);
  if (x) out.push(x);
  out.push(closing([d.label], ctx));
  return fillVerseNotes(out, d.passage ? [d.passage] : [], d.xrefs, ctx);
}

export interface TopicStop {
  title: string;
  label: string;
  question: string;
  passage: PassageInput | null;
}

/** A topic path (a group of dossiers): overview, then per stop a numbered section and its verses. */
export function deckFromTopicPath(title: string, stops: readonly TopicStop[], ctx: GenContext): Slide[] {
  const newId = idOf(ctx);
  const head = titleSlide(title, ctx.labels.topicPath, newId);
  head.notes = stops.map((s, i) => `${i + 1}. ${s.label} – ${s.title}`).join('\n');
  const out: Slide[] = [head];
  if (stops.length > 1) out.push(outline(ctx.labels.outline, stops.map((s) => s.title), ctx));
  stops.forEach((s, i) => {
    const sec = sectionSlide(String(i + 1), s.title, s.label, newId);
    sec.notes = s.question;
    out.push(sec);
    if (s.passage) out.push(...verseSlides({ ...withLimits(s.passage, ctx, false), verses: s.passage.verses.slice(0, 3) }, newId));
  });
  out.push(closing(stops.map((s) => s.label), ctx));
  return fillVerseNotes(out, stops.flatMap((s) => (s.passage ? [s.passage] : [])), [], ctx);
}

export interface WordStudyInput {
  word: WordInput;
  total: number;
  verseCount: number;
  /** Most frequent renderings in the deck's edition. */
  renderings: { key: string; n: number }[];
  renderingEdition: string;
  /** Key verses (single verses). */
  verses: PassageInput[];
}

/** A word study: word card, renderings, key verses, closing slide. */
export function deckFromWordStudy(w: WordStudyInput, ctx: GenContext): Slide[] {
  const newId = idOf(ctx);
  const card = wordSlide(w.word, newId);
  const count = fill(ctx.labels.occurrences, { n: w.total, v: w.verseCount });
  card.notes = [`${card.strong} ${card.lemma} (${card.translit})`, card.gloss, count].filter(Boolean).join('\n');
  const head = titleSlide(`${card.lemma} · ${card.strong}`, [ctx.labels.wordStudy, card.gloss].filter(Boolean).join(' · '), newId);
  head.notes = count;
  const out: Slide[] = [head, card];
  const items = w.renderings.slice(0, 6).map((r) => `${r.key} (${r.n})`);
  if (items.length > 0) {
    const s = outline(`${ctx.labels.renderings} · ${w.renderingEdition}`, items, ctx, false);
    s.notes = count;
    out.push(s);
  }
  if (w.verses.length > 0) out.push(sectionSlide('', ctx.labels.keyVerses, '', newId));
  out.push(...w.verses.slice(0, 8).flatMap((p) => verseSlides(withLimits(p, ctx, false), newId)));
  out.push(closing([card.strong, ...w.verses.slice(0, 5).map((p) => passageRef(p))], ctx));
  return fillVerseNotes(out, w.verses, [], ctx);
}

export interface GuideInput {
  passage: PassageInput;
  keywords: WordInput[];
  xrefs: XrefInput[];
  quotes: QuoteInput[];
}

/** A passage guide: text, outline, key words (word cards), cross references, Socinian quotes. */
export function deckFromGuide(g: GuideInput, ctx: GenContext): Slide[] {
  const newId = idOf(ctx);
  const p = g.passage;
  const head = titleSlide(passageRef(p, 'long'), [ctx.labels.guide, p.edition].join(' · '), newId);
  head.notes = verseNotes(passageRef(p), p.edition, '', [], ctx.labels);
  const out: Slide[] = [head];
  const heads = (p.headings ?? []).filter((h) => h.level === 1).map((h) => h.text);
  const uniq = [...new Set(heads)];
  if (uniq.length >= 2) out.push(outline(ctx.labels.outline, uniq, ctx));
  out.push(...verseSlides(withLimits(p, ctx, p.verses.length > 2), newId));
  if (g.keywords.length > 0) {
    out.push(sectionSlide('', ctx.labels.keyWords, g.keywords.map((k) => k.lemma).join(' · '), newId));
    out.push(...g.keywords.slice(0, 3).map((k) => wordSlide(k, newId)));
  }
  const x = xrefSlide(g.xrefs, ctx);
  if (x) out.push(x);
  const quotes = quoteSlides(g.quotes, ctx);
  if (quotes.length > 0) out.push(sectionSlide('', ctx.labels.socinians, '', newId), ...quotes);
  out.push(closing([passageRef(p)], ctx));
  return fillVerseNotes(out, [p], g.xrefs, ctx);
}

/** One verse in several editions, the edition order as chosen. */
export interface CompareRow {
  canonId: number;
  reference: string;
  columns: CompareColumn[];
}

export interface CompareEdition {
  version: string;
  edition: string;
  protected: boolean;
  verses: (PassageVerse & { book: number })[];
}

/** Aligns verses of two or three editions by canon ID (first edition gives the order). */
export function compareRows(editions: readonly CompareEdition[], lang: Lang): CompareRow[] {
  const first = editions[0];
  if (!first) return [];
  const maps = editions.map((e) => new Map(e.verses.map((v) => [v.canonId, v])));
  return first.verses.map((v) => ({
    canonId: v.canonId,
    reference: refOf(v.canonId, v.canonId, lang),
    columns: editions.flatMap((e, i) => {
      const hit = maps[i]?.get(v.canonId);
      if (!hit) return [];
      return [{ version: e.version, edition: e.edition, text: hit.text, protected: e.protected, source: { version: e.version, canonIds: [hit.canonId], book: hit.book, chapter: hit.chapter, verse: hit.verse } }];
    }),
  }));
}

function compareSlides(rows: readonly CompareRow[], ctx: GenContext): CompareSlide[] {
  return rows
    .filter((r) => r.columns.length >= 2)
    .map((r) => ({
      id: idOf(ctx)(),
      kind: 'compare',
      reference: r.reference,
      columns: r.columns.slice(0, 3),
      notes: [r.reference, r.columns.map((c) => c.edition).join(' · ')].join('\n'),
    }));
}

/** A comparison deck: the same verses in two or three editions side by side. */
export function deckFromComparison(title: string, rows: readonly CompareRow[], ctx: GenContext): Slide[] {
  const newId = idOf(ctx);
  const editions = [...new Set(rows.flatMap((r) => r.columns.map((c) => c.edition)))];
  const head = titleSlide(title, `${ctx.labels.comparison} · ${editions.join(' · ')}`, newId);
  head.notes = editions.join('\n');
  const out: Slide[] = [head, ...compareSlides(rows, ctx)];
  out.push(closing([title], ctx));
  return out;
}

/** Verse slides of a deck (for tests and the summary). */
export function verseSlidesOf(slides: readonly Slide[]): VerseSlide[] {
  return slides.filter((s): s is VerseSlide => s.kind === 'verse');
}
