/**
 * Saved searches (V030 F10): what a search tab hands over to be saved, the default name, how a
 * saved search is checked and run (panel parameter `savedRun`) and how the one box matches it.
 * Pure.
 */
import { parseRangeKey } from '../ranges';
import type { BookInfo, SearchScope, Testament, VersionInfo, WorkFacet } from '../../../ipc/api';
import { SAVED_KINDS, type SavedGrammar, type SavedGrammarSlot, type SavedSearch, type SavedSearchFilters, type SavedSearchInput, type SavedSearchKind } from '../../../ipc/searches';
import type { GrammarDim, GrammarLink } from '../../../ipc/grammar';
import { DIMS, MAX_DISTANCE, MAX_SLOTS, slotIsEmpty } from '../grammar/model';
import { meaningVersions, WORK_LANGS } from '../meaning';

/** The state of a search tab that "Save search" stores. */
export type SavedDraft = Omit<SavedSearchInput, 'name'>;

/** Panel parameter that asks the Search panel to show a saved search; `nonce` makes each run new. */
export interface SavedRun {
  kind: SavedSearchKind;
  query: string;
  filters: SavedSearchFilters;
  nonce: number;
}

const MAX_DEFAULT_NAME = 60;

/** Whether this version can run searches of `kind` (a newer version's backup may bring others). */
export function knownKind(kind: string): kind is SavedSearchKind {
  return (SAVED_KINDS as readonly string[]).includes(kind);
}

/** Filters without empty fields, so the same search always serializes alike (no duplicates). */
export function cleanFilters(f: SavedSearchFilters): SavedSearchFilters {
  const out: SavedSearchFilters = {};
  if (f.version) out.version = f.version;
  if (f.scope) {
    const scope: SearchScope = {};
    for (const k of ['testament', 'bookFrom', 'bookTo', 'chapterFrom', 'chapterTo'] as const) {
      const v = f.scope[k];
      if (v != null) (scope as Record<string, unknown>)[k] = v;
    }
    out.scope = scope;
  }
  if (f.range) out.range = f.range;
  if (f.strong) out.strong = { testament: f.strong.testament, number: f.strong.number };
  if (f.area) out.area = f.area;
  if (f.lang) out.lang = f.lang;
  if (f.author) out.author = f.author;
  if (f.workId != null) out.workId = f.workId;
  if (f.work) out.work = { slug: f.work.slug, lang: f.work.lang, title: f.work.title };
  if (f.grammar) {
    const g = sanitizeGrammar(f.grammar);
    if (g) out.grammar = g;
  }
  if (f.basis) out.basis = f.basis;
  return out;
}

const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v !== '' && v.length <= max ? v : undefined);
const int = (v: unknown, min: number, max: number): number | undefined => (Number.isInteger(v) && (v as number) >= min && (v as number) <= max ? (v as number) : undefined);
const testament = (v: unknown): Testament | undefined => (v === 'OT' || v === 'NT' ? v : undefined);
const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);

/**
 * A grammar search with the right types and limits (the backend's): empty words and their links
 * dropped, at most six words, known features only. `null` if no word is left.
 */
export function sanitizeGrammar(raw: unknown): SavedGrammar | null {
  const g = obj(raw);
  const t = testament(g?.testament);
  if (!g || !t || !Array.isArray(g.slots)) return null;
  const rawLinks = Array.isArray(g.links) ? g.links : [];
  const slots: SavedGrammarSlot[] = [];
  const links: GrammarLink[] = [];
  g.slots.slice(0, MAX_SLOTS).forEach((x: unknown, i: number) => {
    const o = obj(x);
    if (!o) return;
    const strongs = (Array.isArray(o.strongs) ? o.strongs : []).filter((n): n is number => int(n, 1, 99999) != null).slice(0, 64);
    const slot: SavedGrammarSlot = { strongs, morph: {} };
    const lemma = str(o.lemma, 60);
    const label = str(o.lemmaLabel, 60);
    if (lemma) slot.lemma = lemma;
    if (label) slot.lemmaLabel = label;
    const morph = obj(o.morph) ?? {};
    for (const d of DIMS) {
      const vals = Array.isArray(morph[d]) ? (morph[d] as unknown[]).filter((v): v is string => typeof v === 'string' && /^[a-z0-9-]{1,40}$/.test(v)).slice(0, 32) : [];
      if (vals.length > 0) slot.morph[d as GrammarDim] = vals;
    }
    if (slotIsEmpty(slot)) return;
    if (slots.length > 0) {
      const l = obj(rawLinks[i - 1]);
      const kind = l?.kind === 'any' || l?.kind === 'within' || l?.kind === 'followed' ? l.kind : 'followed';
      links.push({ kind, distance: int(l?.distance, 0, MAX_DISTANCE) ?? 0, agree: l?.agree === true });
    }
    slots.push(slot);
  });
  return slots.length > 0 ? { testament: t, slots, links } : null;
}

/**
 * The filters of `kind` with the right types and ranges; anything else (other tabs' fields, wrong
 * types, values out of range, from a damaged or hand-made backup) is dropped.
 */
export function sanitizeFilters(kind: SavedSearchKind, raw: unknown): SavedSearchFilters {
  const f = obj(raw) ?? {};
  const out: SavedSearchFilters = {};
  const version = str(f.version, 64);
  if (kind === 'bible' || kind === 'strong') {
    if (version) out.version = version;
    const s = obj(f.scope);
    if (s) {
      const scope: SearchScope = {};
      const t = testament(s.testament);
      if (t) scope.testament = t;
      const from = int(s.bookFrom, 1, 999);
      const to = int(s.bookTo, 1, 999);
      // A reversed range is dropped (with its chapters), not swapped: it was never valid.
      const books = from == null || to == null || from <= to;
      if (books && from != null) scope.bookFrom = from;
      if (books && to != null) scope.bookTo = to;
      if (books && from != null && from === to) {
        const cf = int(s.chapterFrom, 1, 999);
        const ct = int(s.chapterTo, 1, 999);
        if (cf == null || ct == null || cf <= ct) {
          if (cf != null) scope.chapterFrom = cf;
          if (ct != null) scope.chapterTo = ct;
        }
      }
      out.scope = scope;
    }
    // Named search range (0.4.0): the key only; the spans are looked up when the search runs.
    const range = str(f.range, 40);
    if (range && parseRangeKey(range)) out.range = range;
  }
  if (kind === 'strong') {
    const s = obj(f.strong);
    const t = testament(s?.testament);
    const n = int(s?.number, 1, 99999);
    if (t && n != null) out.strong = { testament: t, number: n };
  }
  if (kind === 'works') {
    const lang = str(f.lang, 16);
    const author = str(f.author, 300);
    const workId = int(f.workId, 1, Number.MAX_SAFE_INTEGER);
    const w = obj(f.work);
    const slug = str(w?.slug, 200);
    const wlang = str(w?.lang, 16);
    const title = str(w?.title, 500);
    if (lang) out.lang = lang;
    if (author) out.author = author;
    if (workId != null) out.workId = workId;
    if (slug && wlang && title) out.work = { slug, lang: wlang, title };
  }
  if (kind === 'grammar') {
    const g = sanitizeGrammar(f.grammar);
    if (g) out.grammar = g;
    if (g?.testament === 'NT' && (f.basis === 'na' || f.basis === 'tr' || f.basis === 'all')) out.basis = f.basis;
    const range = str(f.range, 40);
    if (range && parseRangeKey(range)) out.range = range;
  }
  if (kind === 'meaning') {
    if (version) out.version = version;
    if (f.area === 'bible' || f.area === 'works' || f.area === 'all') out.area = f.area;
    const lang = str(f.lang, 16);
    if (lang) out.lang = lang;
  }
  return out;
}

/** A filter value of a saved search that is no longer available (shown as a hint). */
export interface CheckIssue {
  key: string;
  args?: Record<string, string>;
}

/** What is installed now (loaded by the caller; a missing field means "not checked"). */
export interface CheckData {
  versions?: readonly VersionInfo[];
  /** Books of the edition the search will use (`resolvedVersion`). */
  books?: readonly BookInfo[];
  works?: readonly WorkFacet[];
  defaultVersion?: string;
}

/**
 * The edition a saved search will use: its own if installed (and usable by the tab), else the
 * default (Bible and Strong tabs) or none (the Meaning tab picks one itself).
 */
export function resolvedVersion(kind: SavedSearchKind, f: SavedSearchFilters, d: CheckData): string | undefined {
  if (!f.version || !d.versions) return f.version;
  const usable = kind === 'meaning' ? meaningVersions(d.versions) : d.versions;
  if (usable.some((v) => v.code === f.version)) return f.version;
  if (kind === 'meaning') return undefined;
  return d.defaultVersion && d.versions.some((v) => v.code === d.defaultVersion) ? d.defaultVersion : undefined;
}

/**
 * Checks sanitized filters against what is installed: an edition, book range, work, author or
 * language that is gone falls back to the tab's default, with one issue each (shown to the user).
 */
export function checkFilters(kind: SavedSearchKind, f: SavedSearchFilters, d: CheckData): { filters: SavedSearchFilters; issues: CheckIssue[] } {
  const out: SavedSearchFilters = { ...f };
  const issues: CheckIssue[] = [];
  if (f.version && d.versions) {
    const v = resolvedVersion(kind, f, d);
    if (v !== f.version) {
      issues.push({ key: 'search.saved.noVersion', args: { v: f.version } });
      if (v) out.version = v;
      else delete out.version;
    }
  }
  if (out.scope && d.books) {
    const books = d.books;
    const s: SearchScope = { ...out.scope };
    const book = (n: number | undefined) => (n == null ? undefined : books.find((b) => b.book === n));
    const pickedBooks = [s.bookFrom, s.bookTo].filter((n): n is number => n != null);
    const hasBooks = pickedBooks.every((n) => book(n));
    let key: string | null = null;
    if ((s.testament && !books.some((b) => b.testament === s.testament)) || (s.testament && hasBooks && pickedBooks.some((n) => book(n)!.testament !== s.testament))) {
      // Testament missing in the edition, or the books belong to the other one: nothing of the range holds.
      for (const k of Object.keys(s)) delete s[k as keyof SearchScope];
      key = 'search.saved.noRange';
    } else if (!hasBooks) {
      delete s.bookFrom;
      delete s.bookTo;
      delete s.chapterFrom;
      delete s.chapterTo;
      key = s.testament ? 'search.saved.noBooks' : 'search.saved.noRange';
    } else {
      const single = s.bookFrom != null && s.bookFrom === s.bookTo;
      const chapters = single ? (book(s.bookFrom)?.chapterCount ?? 0) : 0;
      if ([s.chapterFrom, s.chapterTo].some((c) => c != null && (!single || c > chapters))) {
        delete s.chapterFrom;
        delete s.chapterTo;
        key = 'search.saved.noChapters';
      }
    }
    if (key) issues.push({ key });
    out.scope = s;
  }
  if (kind === 'works' && d.works) {
    const works = d.works;
    if (f.work || f.workId != null) {
      // The slug survives content updates; the id only together with the same title.
      const hit =
        (f.work && works.find((w) => w.slug === f.work!.slug && w.lang === f.work!.lang)) ||
        works.find((w) => w.id === f.workId && (!f.work || w.title === f.work.title)) ||
        (f.work && works.find((w) => w.title === f.work!.title && w.lang === f.work!.lang));
      if (hit) {
        out.workId = hit.id;
        if (hit.slug) out.work = { slug: hit.slug, lang: hit.lang, title: hit.title };
        else delete out.work;
      } else {
        delete out.workId;
        delete out.work;
        issues.push({ key: 'search.saved.noWork', args: { title: f.work?.title ?? `#${f.workId}` } });
      }
    }
    if (f.author && !works.some((w) => w.author === f.author)) {
      delete out.author;
      issues.push({ key: 'search.saved.noAuthor', args: { name: f.author } });
    }
    if (f.lang && !works.some((w) => w.lang === f.lang)) {
      delete out.lang;
      issues.push({ key: 'search.saved.noWorkLang', args: { lang: f.lang.toUpperCase() } });
    }
  }
  if (kind === 'meaning' && f.lang && !(WORK_LANGS as readonly string[]).includes(f.lang)) {
    delete out.lang;
    issues.push({ key: 'search.saved.noLang', args: { lang: f.lang.toUpperCase() } });
  }
  return { filters: out, issues };
}

/** Whether a search narrows anything: a filter beyond the tab's defaults is set. */
function hasFilter(d: SavedDraft): boolean {
  const f = cleanFilters(d.filters);
  if (d.kind === 'works') return f.lang != null || f.author != null || f.workId != null;
  if (d.kind === 'meaning') return f.area != null && f.area !== 'all';
  return false;
}

/**
 * Whether there is anything to save: a query, a picked Strong entry, or (Works and Meaning tabs)
 * a filter alone.
 */
export function canSave(d: SavedDraft): boolean {
  if (d.kind === 'grammar') return d.filters.grammar != null && sanitizeGrammar(d.filters.grammar) != null;
  return d.query.trim() !== '' || d.filters.strong != null || hasFilter(d);
}

/** Suggested name: the query (shortened), else the Strong number, else the filters (`areaLabel` names a Meaning area). */
export function defaultName(d: SavedDraft, areaLabel: (area: string) => string = (a) => a): string {
  const q = d.query.trim().replace(/\s+/g, ' ');
  if (q) return q.length > MAX_DEFAULT_NAME ? `${q.slice(0, MAX_DEFAULT_NAME - 1)}…` : q;
  const s = d.filters.strong;
  if (s) return `${s.testament === 'OT' ? 'H' : 'G'}${s.number}`;
  const f = d.filters;
  const parts = d.kind === 'works' ? [f.work?.title, f.author, f.lang?.toUpperCase()] : [f.area && areaLabel(f.area), f.lang?.toUpperCase()];
  return parts.filter(Boolean).join(' · ').slice(0, MAX_DEFAULT_NAME);
}

/** Saved searches sorted by name in the UI language. */
export function sortSaved(list: readonly SavedSearch[], lang: string): SavedSearch[] {
  const coll = new Intl.Collator(lang, { sensitivity: 'base', numeric: true });
  return [...list].sort((a, b) => coll.compare(a.name, b.name) || a.id - b.id);
}

/**
 * Panel parameters that show `s` in a Search panel; `null` for a tab this version does not have.
 * The edition travels only inside `savedRun`, which the tab checks before using it.
 */
export function runParams(s: Pick<SavedSearch, 'kind' | 'query' | 'filters'>, nonce = Date.now()): Record<string, unknown> | null {
  if (!knownKind(s.kind)) return null;
  const run: SavedRun = { kind: s.kind, query: s.query, filters: s.filters, nonce };
  return { tab: s.kind, query: s.query, savedRun: run };
}

/** The saved run in panel parameters, if well-formed (filters sanitized for its tab). */
export function savedRunOf(params: Record<string, unknown> | undefined): SavedRun | null {
  const r = params?.savedRun as Partial<SavedRun> | undefined;
  if (!r || typeof r !== 'object' || typeof r.nonce !== 'number' || typeof r.query !== 'string') return null;
  if (typeof r.kind !== 'string' || !knownKind(r.kind)) return null;
  return { kind: r.kind, query: r.query, filters: sanitizeFilters(r.kind, r.filters), nonce: r.nonce };
}

/** Letters without a decomposition that NFD would keep (Polish ł, Danish ø, German ß, …). */
const FOLD_EXTRA: Record<string, string> = { ł: 'l', ø: 'o', ß: 'ss', đ: 'd', æ: 'ae', œ: 'oe', ı: 'i' };

/** Case, accents and the letters of `FOLD_EXTRA` ignored ("Łódź" → "lodz"). */
export const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[łøßđæœı]/g, (c) => FOLD_EXTRA[c] ?? c);

/**
 * One-box match: every word of `q` occurs in the name or the query (case and accents ignored).
 * Returns a score (higher is better) or 0. `listAll` is true when `q` names the feature itself
 * ("gespeicherte Suche"), then every saved search matches.
 */
export function matchSaved(s: SavedSearch, q: string, listAll: boolean): number {
  const words = fold(q).split(/\s+/).filter(Boolean);
  if (words.length === 0) return 0;
  const name = fold(s.name);
  if (name.startsWith(words.join(' '))) return 3;
  const hay = `${name} ${fold(s.query)}`;
  if (words.every((w) => hay.includes(w))) return 2;
  return listAll ? 1 : 0;
}

/** Whether `q` (at least 4 letters) starts one of the names of the feature, e.g. "gespeich". */
export function namesFeature(q: string, names: readonly string[]): boolean {
  const f = fold(q.trim());
  return f.length >= 4 && names.some((n) => fold(n).startsWith(f));
}
