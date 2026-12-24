/**
 * Marking of the compare panel's editions against a chosen base edition (PLAN-1.0.0 §5.2 CW1a):
 * the words of every edition (with their original-word links where a pair needs them) and their
 * marks from `src/core/diff/againstBase.ts`. Links come from the parallel reader's per-token Strong
 * rows (`readerApi.parallel`) for the base's own chapter(s) of the passage, loaded only for the
 * editions a pair needs.
 */
import { useEffect, useMemo, useState } from 'react';
import { readerApi, type VersionColumn } from '../../ipc/reader';
import { collectStrongLinks, markWords, marksAgainstBase, needsLemmas, strongLinks, type DiffOptions, type EditionMarks, type LemmaLink, type MarkEdition, type MarkWord } from '../../core/diff';

/** Editions per `reader_parallel` call besides the base (the command takes at most 6). */
const PER_CALL = 5;

export interface BaseMarks {
  base: string;
  /** Mode, marked words per verse index and count, per edition code. */
  editions: Map<string, EditionMarks>;
  /** Words of every verse, per edition code (the marks index into them). */
  words: Map<string, MarkWord[][]>;
  /** Link data for the pairs that need it is still loading. */
  loading: boolean;
  /** Editions whose link data could not be loaded (not compared by lemma). */
  failed: string[];
}

type Loader = (versions: string[], book: number, chapter: number) => Promise<VersionColumn[]>;

export interface LoadedLinks {
  links: Map<string, Map<string, LemmaLink[]>>;
  failed: string[];
}

/**
 * Original-word links of `codes` (base first) for the base's own chapters (`book:chapter` in its
 * numbering, which `reader_parallel` maps to canon ids for the others). An edition whose calls all
 * fail is listed in `failed`.
 */
export async function loadLinks(codes: readonly string[], chapters: readonly (readonly [number, number])[], load: Loader = readerApi.parallel): Promise<LoadedLinks> {
  const [base, ...rest] = codes;
  const links = new Map<string, Map<string, LemmaLink[]>>();
  if (!base || rest.length === 0) return { links, failed: [] };
  const calls: string[][] = [];
  for (let i = 0; i < rest.length; i += PER_CALL) calls.push([base, ...rest.slice(i, i + PER_CALL)]);
  const jobs = chapters.flatMap(([book, chapter]) => calls.map((c) => ({ codes: c, run: () => load(c, book, chapter) })));
  const results = await Promise.allSettled(jobs.map((j) => j.run()));
  const failed = new Set<string>();
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') {
      for (const col of r.value) links.set(col.version, collectStrongLinks(col.verses, links.get(col.version)));
    } else {
      console.warn('compare: original-word links not loaded', jobs[i]!.codes, r.reason);
      for (const c of jobs[i]!.codes) failed.add(c);
    }
  });
  return { links, failed: [...failed].filter((c) => !links.has(c)) };
}

/** Marks of `columns` against `base` (null: off, or the base is not in the passage). */
export function useBaseMarks(columns: readonly VersionColumn[] | null, base: string | null, o: DiffOptions): BaseMarks | null {
  const baseCol = (base && columns?.find((c) => c.version === base)) || null;
  // The base's own chapters of the passage (its numbering may differ from the canon's).
  const chapters = useMemo(() => [...new Set((baseCol?.verses ?? []).map((v) => `${v.book}:${v.chapter}`))], [baseCol]);
  const want = useMemo(
    () => (baseCol && columns ? needsLemmas({ code: baseCol.version, lang: baseCol.lang }, columns.map((c) => ({ code: c.version, lang: c.lang })), o) : []),
    [baseCol, columns, o],
  );
  const wantKey = want.length > 0 ? `${chapters.join(',')}|${want.join(',')}` : '';
  const [loaded, setLoaded] = useState<({ key: string } & LoadedLinks) | null>(null);

  useEffect(() => {
    if (!wantKey) return;
    let live = true;
    const pairs = chapters.map((c) => c.split(':').map(Number) as [number, number]);
    void loadLinks(want, pairs).then((r) => live && setLoaded({ key: wantKey, ...r }));
    return () => {
      live = false;
    };
    // `want` and `chapters` are keyed by `wantKey`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantKey]);

  const ready = !wantKey || loaded?.key === wantKey;
  const linkMaps = ready && wantKey ? loaded!.links : null;

  // Words with their links: recomputed when the passage or the links change, not on an option toggle.
  const editions = useMemo(() => {
    if (!baseCol || !columns) return null;
    return columns.map((c): MarkEdition => {
      const map = linkMaps?.get(c.version);
      const links = map ? strongLinks(map) : null;
      return { code: c.version, lang: c.lang, verses: c.verses.map((v) => ({ canonIds: v.canonIds, words: markWords(v.text, v.tokensJson, v.canonIds[0] ?? 0, links) })) };
    });
  }, [baseCol, columns, linkMaps]);

  return useMemo(() => {
    const b = editions?.find((e) => e.code === baseCol?.version);
    if (!editions || !b) return null;
    const words = new Map(editions.map((e) => [e.code, e.verses.map((v) => [...v.words])]));
    return { base: b.code, editions: marksAgainstBase(b, editions, o), words, loading: !ready, failed: ready && wantKey ? loaded!.failed : [] };
  }, [editions, baseCol, o, ready, wantKey, loaded]);
}
