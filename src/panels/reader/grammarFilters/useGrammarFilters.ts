/**
 * Grammar filters in one reader: the panel's filter list, the hits of every shown filter in the
 * chapter (`grammar_chapter_hits`, one bounded call per filter and canon chapter), and the slots
 * of every word as the `data-gf` value for `ChapterView` (`wordGf`) and `InterlinearView` (`srcGf`).
 *
 * A word is matched through its original-language words: its own links (tagged texts), its
 * pairing with the tagged words (original-language editions without tokens, `pairChapter`) or its
 * likely word alignment (translations). Not in parallel mode (like "highlight this lemma").
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { inTauri } from '../../../ipc/api';
import { grammarApi, grammarErrorKey, type ChapterHits, type GrammarTestament } from '../../../ipc/grammar';
import { vfApi } from '../../../ipc/visualFilters';
import type { ChapterData, ReaderVerse } from '../../../ipc/reader';
import type { VerseToken } from '../../../core/tokens';
import { alignKey, isLikely, type WordLookups } from '../words';
import { basisOf, pairChapter, type SourceWord } from '../visualFilters/align';
import { vfTestament } from '../visualFilters/useVfReader';
import { canonChapters, filtersOf, gfValue, hitVerses, mergeHits, queryOf, slotOfIndex, slotsBySource, testamentOfBook, type GrammarFilter } from './model';

export interface GfReaderInput {
  /** The panel parameter `grammarFilters` (sanitized here). */
  raw: unknown;
  save: (list: GrammarFilter[]) => void;
  /** The rows drawn (before the visual filter) and the rows the visual filter made of them. */
  data: ChapterData | null;
  vfData: ChapterData | null;
  mode: string;
  version: string;
  lang: string | undefined;
  book: number;
  chapter: number;
  lookups: WordLookups;
}

export type GfStatus = 'off' | 'other' | 'loading' | 'ready' | 'error';

export interface GfItem {
  filter: GrammarFilter;
  slot: number;
  /** `other`: the filter is for the other testament; `error`: see `error` (i18n key `grammar.err.*`). */
  status: GfStatus;
  matches: number | null;
  truncated: boolean;
  error: string | null;
}

export interface GfReader {
  /** Testament of the chapter where filters apply (not in parallel mode), else null. */
  testament: GrammarTestament | null;
  filters: GrammarFilter[];
  items: GfItem[];
  /** Canon verses with a hit of a shown filter, ascending. */
  hits: number[];
  /** Rows for read mode (with plain word tokens where an original edition has none). */
  data: ChapterData | null;
  wordGf?: (row: ReaderVerse, token: VerseToken) => string | undefined;
  srcGf?: (srcWordId: number | null) => string | undefined;
  save: (list: GrammarFilter[]) => void;
}

type Loaded = { ok: true; hits: ChapterHits } | { ok: false; error: string };

const RETRY_MS = 1500;
/** Answers kept for going back and forth (four filters over a few chapters). */
const KEEP = 32;

function put(m: ReadonlyMap<string, Loaded>, key: string, v: Loaded): Map<string, Loaded> {
  const out = new Map(m);
  out.delete(key);
  out.set(key, v);
  for (const k of out.keys()) {
    if (out.size <= KEEP) break;
    out.delete(k);
  }
  return out;
}

function tokenless(data: ChapterData | null): boolean {
  return !!data?.verses.some((v) => v.tokensJson.trim() === '[]' || v.tokensJson.trim() === '');
}

export function useGrammarFilters({ raw, save, data, vfData, mode, version, lang, book, chapter, lookups }: GfReaderInput): GfReader {
  const filters = useMemo(() => filtersOf(raw), [raw]);
  const testament = mode === 'parallel' ? null : testamentOfBook(book);

  // What to ask: one call per shown filter and canon chapter of the rows.
  const chapters = useMemo(() => canonChapters(data?.verses.flatMap((v) => v.canonIds) ?? [], { book, chapter }), [data, book, chapter]);
  const asks = useMemo(
    () =>
      filters.flatMap((f) => {
        const q = f.on && testament && f.grammar.testament === testament ? queryOf(f) : null;
        return q ? chapters.map((c) => ({ id: f.id, key: `${JSON.stringify(q)}@${c}`, q, book: Math.floor(c / 1000), chapter: c % 1000 })) : [];
      }),
    [filters, testament, chapters],
  );
  const askKey = asks.map((a) => a.key).join('\n');
  const [loaded, setLoaded] = useState<ReadonlyMap<string, Loaded>>(new Map());
  useEffect(() => {
    if (!inTauri()) return;
    const missing = asks.filter((a) => !loaded.has(a.key));
    if (missing.length === 0) return;
    let live = true;
    const timers: ReturnType<typeof setTimeout>[] = [];
    for (const a of missing) {
      const load = (attempt: number) => {
        grammarApi
          .chapterHits(a.q, a.book, a.chapter)
          .then((hits) => live && setLoaded((m) => put(m, a.key, { ok: true, hits })))
          .catch((e: unknown) => {
            if (!live) return;
            const key = grammarErrorKey(e);
            // A query error stays; anything else (the index still loading, a busy store) is retried once.
            if (!key && attempt === 1) timers.push(setTimeout(() => load(2), RETRY_MS));
            else setLoaded((m) => put(m, a.key, { ok: false, error: key ?? 'load' }));
          });
      };
      load(1);
    }
    return () => {
      live = false;
      timers.forEach(clearTimeout);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `asks` is captured by `askKey`; `loaded` only filters what is asked
  }, [askKey]);

  // Original-language editions without word tokens: pair their words with the tagged source words.
  const needPairs = mode === 'read' && asks.length > 0 && vfTestament(mode, lang, book) != null && tokenless(data);
  const range = needPairs && data ? [Math.min(...data.verses.flatMap((v) => v.canonIds)), Math.max(...data.verses.flatMap((v) => v.canonIds))] : null;
  const rangeKey = range && Number.isFinite(range[0]) ? `${range[0]}-${range[1]}` : '';
  const [source, setSource] = useState<{ key: string; words: SourceWord[] } | null>(null);
  useEffect(() => {
    if (!rangeKey || !inTauri()) return;
    let live = true;
    const [from, to] = rangeKey.split('-').map(Number) as [number, number];
    vfApi
      .sourceWords(from, to)
      .then((r) => live && setSource({ key: rangeKey, words: r.words }))
      .catch((e: unknown) => {
        console.warn(`grammar filters: source words ${rangeKey}`, e);
        if (live) setSource({ key: rangeKey, words: [] });
      });
    return () => {
      live = false;
    };
  }, [rangeKey]);
  const words = source?.key === rangeKey ? source.words : null;
  const paired = useMemo(() => {
    if (!needPairs || !data || !words || !testament) return null;
    return pairChapter(data, words, testament, testament === 'NT' ? basisOf(version) : null);
  }, [needPairs, data, words, testament, version]);

  const items = useMemo<GfItem[]>(
    () =>
      filters.map((filter, i) => {
        const slot = slotOfIndex(i);
        const base = { filter, slot, matches: null, truncated: false, error: null };
        if (!filter.on) return { ...base, status: 'off' as const };
        if (!testament || filter.grammar.testament !== testament) return { ...base, status: 'other' as const };
        const parts = asks.filter((a) => a.id === filter.id).map((a) => loaded.get(a.key));
        const failed = parts.find((p): p is { ok: false; error: string } => p != null && !p.ok);
        if (failed) return { ...base, status: 'error' as const, error: failed.error };
        if (parts.length === 0 || parts.some((p) => p == null)) return { ...base, status: 'loading' as const };
        const merged = mergeHits(parts.flatMap((p) => (p?.ok ? [p.hits] : [])));
        return { ...base, status: 'ready' as const, matches: merged.matches, truncated: merged.truncated };
      }),
    [filters, testament, asks, loaded],
  );

  const shown = useMemo(
    () =>
      items
        .filter((it) => it.status === 'ready')
        .map((it) => {
          const parts = asks.filter((a) => a.id === it.filter.id).map((a) => loaded.get(a.key));
          return { slot: it.slot, verses: mergeHits(parts.flatMap((p) => (p?.ok ? [p.hits] : []))).verses };
        }),
    [items, asks, loaded],
  );
  const hits = useMemo(() => hitVerses(shown), [shown]);
  const bySource = useMemo(() => slotsBySource(shown), [shown]);

  const wordGf = useCallback(
    (row: ReaderVerse, token: VerseToken) => {
      let ids = token.srcWordIds;
      if (ids.length === 0) {
        const p = paired?.ids.get(`${row.verse}:${token.index}`);
        ids = p != null ? [p] : (lookups.aligned.get(alignKey(row.verse, token.index)) ?? []).filter(isLikely).map((a) => a.id);
      }
      return gfValue(bySource, ids);
    },
    [paired, lookups, bySource],
  );
  const srcGf = useCallback((id: number | null) => (id == null ? undefined : gfValue(bySource, [id])), [bySource]);
  const any = bySource.size > 0;

  // `pairChapter` makes the same plain tokens as the visual filter; when that one changed the rows,
  // its rows are drawn (they carry its slots).
  const rows = vfData !== data ? vfData : (paired?.data ?? vfData);
  return useMemo(
    () => ({ testament, filters, items, hits, data: rows, wordGf: any ? wordGf : undefined, srcGf: any ? srcGf : undefined, save }),
    [testament, filters, items, hits, rows, any, wordGf, srcGf, save],
  );
}
