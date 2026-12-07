/**
 * „Präsentation aus …“: loads the material for a generator (`generators.ts`) through the IPC layer
 * and puts the finished deck into the slides panel. One entry point for every place in the app
 * (one box, context menus, panel buttons, the slides panel itself): `presentFrom(source)`.
 *
 * Content protection: free editions are read as text; the Racovian NT only through the chapter
 * query (read guard) and only as long as the export guard would allow it (`fitToGuard`); work
 * quotes only as offset windows (`slides_quote_windows`), their text later via `slides_quote`.
 */
import { formatReference, fromCanonId, type Lang } from '../../core/bibleref';
import { translate, type UiLang } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { openPanel } from '../../app/workspaceApi';
import { api, inTauri, userApi, type Anchor, type Testament, type VersionInfo } from '../../ipc/api';
import { parseQuery as parseSearch } from '../search/query';
import { newDeck, quoteSlide, type PassageInput, type PassageVerse, type Slide, type WordInput } from './deck';
import { dossierById, dossierGroups } from './dossiers';
import {
  compareRows,
  deckFromComparison,
  deckFromDossier,
  deckFromGuide,
  deckFromRange,
  deckFromSearch,
  deckFromTopicPath,
  deckFromVerseList,
  deckFromWordStudy,
  fitToGuard,
  MAX_LIST_VERSES,
  type CompareEdition,
  type GenContext,
  type GenLabels,
  type QuoteInput,
  type XrefInput,
} from './generators';
import { useSlides } from './store';
import { slideTheme } from './themes';
import './texts';
import './texts.themes';

/** What a presentation can be made from. Canon IDs are `BBCCCVVV`. */
export type PresentSource =
  | { kind: 'range'; from: number; to: number; version?: string }
  | { kind: 'list'; title: string; ranges: { from: number; to: number }[]; version?: string }
  | { kind: 'collection'; id: number; title: string }
  | { kind: 'search'; query: string; version?: string; canonIds?: number[]; total?: number }
  | { kind: 'dossier'; id: string }
  | { kind: 'topic'; groupId: string }
  | { kind: 'word'; testament: Testament; number: number; canonId?: number | null }
  | { kind: 'guide'; from: number; to: number; version?: string }
  | { kind: 'compare'; from: number; to: number; versions?: string[] };

export interface BuiltDeck {
  title: string;
  slides: Slide[];
}

const lang = (): UiLang => useSettings.getState().uiLang;
const tr = (key: string, vars?: Record<string, string | number>) => translate(lang(), key, vars);

export function genLabels(): GenLabels {
  const keys: (keyof GenLabels)[] = [
    'outline', 'crossRefs', 'context', 'readAgain', 'question', 'socinians', 'keyWords', 'keyVerses', 'comparison',
    'renderings', 'occurrences', 'search', 'hits', 'dossier', 'topicPath', 'wordStudy', 'guide',
  ];
  return Object.fromEntries(keys.map((k) => [k, tr(k === 'outline' ? 'slides.outline' : `slides.gen.${k}`)])) as unknown as GenLabels;
}

function context(refLang: Lang): GenContext {
  const s = useSlides.getState();
  return { lang: refLang, labels: genLabels(), maxChars: slideTheme(s.deck.theme, s.deck.style).maxVerseChars, closingUrl: s.closingUrl };
}

// -------------------------------------------------------------------------------------------------
// Editions
// -------------------------------------------------------------------------------------------------

/** Editions to compare with, by UI language (free editions only). */
const COMPARE_ORDER: Readonly<Record<UiLang, readonly string[]>> = {
  de: ['LUT1912', 'ELB1905', 'KJV', 'BSB'],
  en: ['BSB', 'KJV', 'LUT1912', 'ELB1905'],
  pl: ['PLBG', 'KJV', 'BSB', 'LUT1912'],
};

let versionsCache: Promise<VersionInfo[]> | null = null;
function versions(): Promise<VersionInfo[]> {
  if (!versionsCache) versionsCache = api.listVersions().catch(() => {
    versionsCache = null;
    return [];
  });
  return versionsCache;
}

function refLangOf(e: Pick<VersionInfo, 'lang'> | undefined): Lang {
  return e?.lang === 'en' ? 'en' : 'de';
}

/** The edition to use: the requested one, else the default edition, else the language default. */
async function edition(code?: string): Promise<VersionInfo | null> {
  const all = await versions();
  const wanted = code ?? useSettings.getState().defaultVersion;
  return all.find((v) => v.code === wanted) ?? all.find((v) => v.code === COMPARE_ORDER[lang()][0]) ?? all[0] ?? null;
}

/** A free edition (for cross-reference previews and search fallbacks). */
async function freeEdition(code?: string): Promise<VersionInfo | null> {
  const e = await edition(code);
  if (e && !e.protected) return e;
  const all = await versions();
  return all.find((v) => v.code === COMPARE_ORDER[lang()][0] && !v.protected) ?? all.find((v) => !v.protected) ?? null;
}

/** Two or three editions: `primary` first, then free editions in the language's order. */
async function compareEditions(primary: VersionInfo, codes?: string[]): Promise<VersionInfo[]> {
  const all = await versions();
  if (codes && codes.length > 0) return codes.flatMap((c) => all.filter((v) => v.code === c)).slice(0, 3);
  const rest = COMPARE_ORDER[lang()].filter((c) => c !== primary.code).flatMap((c) => all.filter((v) => v.code === c && !v.protected));
  return [primary, ...rest].slice(0, 3);
}

// -------------------------------------------------------------------------------------------------
// Text
// -------------------------------------------------------------------------------------------------

type LoadedVerse = PassageVerse & { book: number };

/** Sections of quote blocks, known from their windows (the guard frames quotes by section). */
const quoteSections = new Map<string, number>();
const sectionOf = (workId: number, blockId: number): number | undefined => quoteSections.get(`${workId}:${blockId}`);

/** Verses of a canon range in an edition (free: passage query, protected: chapter query). */
async function canonVerses(e: VersionInfo, from: number, to: number): Promise<LoadedVerse[]> {
  if (!e.protected) {
    try {
      const [text] = await api.passageText([e.code], from, to);
      if (text) return text.verses.map((v) => ({ book: v.book, chapter: v.chapter, verse: v.verse, canonId: v.canonId, text: v.text }));
    } catch {
      // Modules are not in the passage query: fall back to chapters.
    }
  }
  const a = fromCanonId(from);
  const b = fromCanonId(to);
  const lastChapter = b.book === a.book ? b.chapter : a.chapter;
  const out: LoadedVerse[] = [];
  for (let c = a.chapter; c <= lastChapter && c < a.chapter + 30; c++) {
    const rows = await api.getChapter(e.code, a.book, c).catch(() => []);
    for (const r of rows) if (r.canonId >= from && r.canonId <= to && r.verse > 0 && r.text.trim()) out.push({ book: r.book, chapter: r.chapter, verse: r.verse, canonId: r.canonId, text: r.text });
  }
  return out;
}

function passageOf(e: VersionInfo, verses: LoadedVerse[], headings: PassageInput['headings'] = []): PassageInput | null {
  const first = verses[0];
  const last = verses.at(-1);
  if (!first || !last) return null;
  return {
    range: { book: first.book, chapterFrom: first.chapter, verseFrom: first.verse, chapterTo: last.chapter, verseTo: last.verse },
    lang: refLangOf(e),
    version: e.code,
    edition: e.title,
    protected: e.protected,
    verses: verses.map(({ chapter, verse, canonId, text }) => ({ chapter, verse, canonId, text })),
    headings,
  };
}

async function loadCanon(e: VersionInfo, from: number, to: number, withHeadings = true): Promise<PassageInput | null> {
  const verses = await canonVerses(e, from, to);
  const first = verses[0];
  const last = verses.at(-1);
  const headings = withHeadings && first && last ? await api.slidesHeadings(e.code, first.book, first.chapter, last.chapter).catch(() => []) : [];
  return passageOf(e, verses, headings);
}

async function xrefs(from: number, to: number): Promise<XrefInput[]> {
  const free = await freeEdition();
  if (!free) return [];
  const refs = await api.guideCrossRefs(from, to, free.code).catch(() => []);
  return refs.map((r) => ({ sourceCanon: r.sourceCanon, targetFrom: r.targetFrom, targetTo: r.targetTo }));
}

/** Work quote windows for a passage in the UI language (DE, else EN): offsets only. */
async function quotes(from: number, to: number): Promise<QuoteInput[]> {
  const refs = await api.guideWorkRefs(from, to, lang() === 'de' ? 'de' : 'en', 0, 12).catch(() => null);
  if (!refs) return [];
  const ids = refs.hits.filter((h) => !h.inFootnote && h.tier !== 'chapter').map((h) => h.refId).slice(0, 8);
  if (ids.length === 0) return [];
  const windows = await api.slidesQuoteWindows(ids).catch(() => []);
  for (const w of windows) quoteSections.set(`${w.workId}:${w.blockId}`, w.sectionId);
  return windows.map((w) => ({
    workId: w.workId,
    blockId: w.blockId,
    sectionId: w.sectionId,
    start: w.start,
    end: w.end,
    author: w.author ?? '',
    workTitle: w.workTitle,
    sectionTitle: w.sectionTitle,
  }));
}

async function lexiconWord(testament: Testament, number: number, canonId: number | null, refLang: Lang): Promise<WordInput | null> {
  const entry = await api.getStrong(testament, number).catch(() => null);
  if (!entry) return null;
  const en = lang() === 'en';
  return {
    testament,
    number,
    lemma: entry.lemma ?? '',
    translit: entry.translit ?? '',
    gloss: (en ? entry.glossEn : (entry.glossDe ?? entry.glossEn)) ?? '',
    definition: (en ? entry.defEn : (entry.defDe ?? entry.defEn)) ?? '',
    reference: canonId ? formatReference(canonId, canonId, refLang, 'short') : '',
  };
}

/** Picks `n` rows spread over a list (first, last and evenly between), distinct books first. */
export function spread<T extends { book: number }>(rows: readonly T[], n: number): T[] {
  if (rows.length <= n) return [...rows];
  const byBook = new Map<number, T>();
  for (const r of rows) if (!byBook.has(r.book)) byBook.set(r.book, r);
  const firsts = [...byBook.values()];
  const pool = firsts.length >= n ? firsts : rows;
  const out: T[] = [];
  for (let i = 0; i < n; i++) out.push(pool[Math.round((i * (pool.length - 1)) / Math.max(1, n - 1))] as T);
  return [...new Set(out)];
}

function ranges(canonIds: readonly number[]): { from: number; to: number }[] {
  const sorted = [...new Set(canonIds)].sort((a, b) => a - b);
  const out: { from: number; to: number }[] = [];
  for (const id of sorted) {
    const last = out.at(-1);
    if (last && id === last.to + 1) last.to = id;
    else out.push({ from: id, to: id });
  }
  return out;
}

/** Contiguous runs of selected verses (for the reader selection). */
export function canonRuns(canonIds: readonly number[]): { from: number; to: number }[] {
  return ranges(canonIds);
}

function refText(from: number, to: number, l: Lang): string {
  return formatReference(from, to === from ? undefined : to, l, 'short').replace(/(\d)-(\d)/g, '$1–$2');
}

// -------------------------------------------------------------------------------------------------
// Building
// -------------------------------------------------------------------------------------------------

export async function buildDeck(source: PresentSource): Promise<BuiltDeck | { error: string }> {
  if (!inTauri()) return { error: tr('slides.notInTauri') };
  switch (source.kind) {
    case 'range': {
      const e = await edition(source.version);
      if (!e) return { error: tr('content.missing') };
      const p = await loadCanon(e, source.from, source.to);
      if (!p) return { error: tr('slides.noVerses') };
      const ctx = context(p.lang);
      return { title: refText(source.from, source.to, p.lang), slides: deckFromRange(p, await xrefs(source.from, source.to), ctx) };
    }
    case 'list':
    case 'collection': {
      const e = await edition(source.kind === 'list' ? source.version : undefined);
      if (!e) return { error: tr('content.missing') };
      const ctx = context(refLangOf(e));
      let list = source.kind === 'list' ? source.ranges : [];
      const extra: Slide[] = [];
      if (source.kind === 'collection') {
        const items = await userApi.collectionItems(source.id);
        list = items.flatMap((i) => (i.anchor.type === 'bible' ? [{ from: i.anchor.canonFrom, to: i.anchor.canonTo }] : []));
        extra.push(...(await workQuoteSlides(items.map((i) => i.anchor))));
      }
      const passages = (await Promise.all(list.slice(0, MAX_LIST_VERSES).map((r) => loadCanon(e, r.from, r.to, false)))).filter((p): p is PassageInput => p !== null);
      if (passages.length === 0 && extra.length === 0) return { error: tr('slides.noVerses') };
      const all = await Promise.all(list.slice(0, MAX_LIST_VERSES).map((r) => xrefs(r.from, r.to)));
      const slides = deckFromVerseList(source.title, passages, all.flat(), ctx);
      // Work quotes of a collection go before the closing slide.
      slides.splice(Math.max(1, slides.length - 1), 0, ...extra);
      return { title: source.title || passages.map((p) => refText(p.verses[0]!.canonId, p.verses.at(-1)!.canonId, p.lang)).join(' · '), slides: fitToGuard(slides, () => undefined) };
    }
    case 'search': {
      const e = await freeEdition(source.version);
      if (!e) return { error: tr('content.missing') };
      const ctx = context(refLangOf(e));
      let ids = source.canonIds ?? [];
      let total = source.total ?? ids.length;
      if (ids.length === 0) {
        const parsed = parseSearch(source.query);
        if (parsed.error) return { error: tr('slides.noVerses') };
        const page = await api.searchBible(e.code, parsed.query, {}, 0, MAX_LIST_VERSES, false);
        ids = page.hits.map((h) => h.canonId);
        total = page.total;
      }
      const passages = (await Promise.all(ids.slice(0, MAX_LIST_VERSES).map((id) => loadCanon(e, id, id, false)))).filter((p): p is PassageInput => p !== null);
      if (passages.length === 0) return { error: tr('slides.noVerses') };
      return { title: tr('slides.gen.search', { q: source.query }), slides: deckFromSearch(source.query, total, passages, [], ctx) };
    }
    case 'dossier': {
      const d = dossierById(source.id, lang());
      const e = await edition();
      if (!d || !e) return { error: tr('slides.noVerses') };
      const primary = e.protected ? await freeEdition() : e;
      if (!primary) return { error: tr('content.missing') };
      const ctx = context(refLangOf(primary));
      const passage = await loadCanon(primary, d.canonFrom, d.canonTo);
      const others = (await compareEditions(primary)).filter((v) => !v.protected);
      const editions: CompareEdition[] = await Promise.all(
        others.map(async (v) => ({ version: v.code, edition: v.title, protected: false, verses: await canonVerses(v, d.canonFrom, d.canonTo) })),
      );
      const groups = dossierGroups(lang());
      const slides = deckFromDossier(
        {
          title: d.title,
          label: d.label,
          groupTitle: groups.find((g) => g.id === d.group)?.title ?? '',
          question: d.question,
          passage,
          compare: compareRows(editions, ctx.lang),
          quotes: await quotes(d.canonFrom, d.canonTo),
          xrefs: await xrefs(d.canonFrom, d.canonTo),
        },
        ctx,
      );
      return { title: d.title, slides: fitToGuard(slides, sectionOf) };
    }
    case 'topic': {
      const g = dossierGroups(lang()).find((x) => x.id === source.groupId);
      const e = await freeEdition();
      if (!g || !e) return { error: tr('slides.noVerses') };
      const ctx = context(refLangOf(e));
      const stops = await Promise.all(
        g.dossiers.map(async (d) => ({ title: d.title, label: d.label, question: d.question, passage: await loadCanon(e, d.canonFrom, d.canonTo, false) })),
      );
      return { title: g.title, slides: deckFromTopicPath(g.title, stops, ctx) };
    }
    case 'word': {
      const e = await freeEdition();
      if (!e) return { error: tr('content.missing') };
      const ctx = context(refLangOf(e));
      const word = await lexiconWord(source.testament, source.number, source.canonId ?? null, ctx.lang);
      if (!word) return { error: tr('slides.noWord') };
      const study = await api.wordStudy(source.testament, source.number).catch(() => null);
      const conc = await api.wordConcordance(source.testament, source.number, e.code, { offset: 0, limit: 200 }).catch(() => null);
      const rows = spread(conc?.rows ?? [], 6);
      const verses = rows.flatMap((r) => {
        const p = passageOf(e, [{ book: r.book, chapter: r.chapter, verse: r.verse, canonId: r.canonId, text: r.text }]);
        return p ? [p] : [];
      });
      const rend = study?.renderings.find((r) => r.version === e.code) ?? study?.renderings.find((r) => !r.protected);
      const slides = deckFromWordStudy(
        {
          word,
          total: study?.total ?? 0,
          verseCount: study?.verses ?? 0,
          renderings: (rend?.items ?? []).map((i) => ({ key: i.key, n: i.n })),
          renderingEdition: rend?.version ?? e.code,
          verses,
        },
        ctx,
      );
      return { title: `${word.lemma} · ${source.testament === 'OT' ? 'H' : 'G'}${source.number}`, slides };
    }
    case 'guide': {
      const e = await edition(source.version);
      if (!e) return { error: tr('content.missing') };
      const passage = await loadCanon(e, source.from, source.to);
      if (!passage) return { error: tr('slides.noVerses') };
      const ctx = context(passage.lang);
      const kws = await api.guideKeywords(source.from, source.to).catch(() => []);
      const keywords = (await Promise.all(kws.slice(0, 3).map((k) => lexiconWord(k.testament, k.strong, null, ctx.lang)))).filter((w): w is WordInput => w !== null);
      const slides = deckFromGuide({ passage, keywords, xrefs: await xrefs(source.from, source.to), quotes: await quotes(source.from, source.to) }, ctx);
      return { title: refText(source.from, source.to, passage.lang), slides: fitToGuard(slides, sectionOf) };
    }
    case 'compare': {
      const e = await edition(source.versions?.[0]);
      if (!e) return { error: tr('content.missing') };
      const chosen = await compareEditions(e, source.versions);
      const ctx = context(refLangOf(chosen[0]));
      const editions: CompareEdition[] = await Promise.all(
        chosen.map(async (v) => ({ version: v.code, edition: v.title, protected: v.protected, verses: (await canonVerses(v, source.from, source.to)).slice(0, 40) })),
      );
      const rows = compareRows(editions, ctx.lang);
      if (rows.length === 0) return { error: tr('slides.noVerses') };
      const title = refText(source.from, source.to, ctx.lang);
      return { title, slides: fitToGuard(deckFromComparison(title, rows, ctx), () => undefined) };
    }
  }
}


/** Work anchors of a collection become quote slides (references only). */
async function workQuoteSlides(anchors: readonly Anchor[]): Promise<Slide[]> {
  const works = anchors.some((a) => a.type === 'work') ? await api.listWorks().catch(() => []) : [];
  const out: Slide[] = [];
  for (const a of anchors) {
    if (a.type !== 'work') continue;
    const w = works.find((x) => x.slug === a.workSlug && x.lang === a.lang);
    if (!w) continue;
    out.push(quoteSlide({ workId: w.id, blockId: a.blockId, start: a.charStart, end: a.charEnd }, w.author ?? '', w.title));
  }
  return out;
}

/**
 * Builds a deck from a source and opens it in the slides panel: a new deck (keeping the current
 * design and format) or appended to the open one. Returns an error text or null.
 */
export async function presentFrom(source: PresentSource, opts: { append?: boolean } = {}): Promise<string | null> {
  const built = await buildDeck(source).catch((e: unknown) => ({ error: String(e instanceof Error ? e.message : e) }));
  if ('error' in built) return built.error;
  const s = useSlides.getState();
  if (opts.append && s.deck.slides.length > 0) {
    s.setSlides([...s.deck.slides, ...built.slides], s.deck.slides.length);
  } else {
    const deck = { ...newDeck(built.title, built.slides, Date.now()), theme: s.deck.theme ?? 'socinus', style: s.deck.style, format: s.deck.format };
    s.setDeck(deck, true);
  }
  openPanel('slides', {}, { reuse: true });
  return null;
}
