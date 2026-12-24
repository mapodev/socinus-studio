/**
 * Works in the one box (PLAN-1.0.0 §4.2 PT1): a work by its title in any of its languages, by its
 * original title ("De Ecclesia", `originalTitles.ts`), its author or its slug, and, after the prefix "work:"
 * ("Werk:", "Dzieło:"), sections by their heading. Titles and headings only, never work text: the
 * catalogue (`list_works`) and the tables of contents (`get_work_toc`) are what the library panel
 * shows anyway. Loaded on the first query (`src/app/palette/featureSources.ts`).
 */
import { translate, type UiLang } from '../../app/i18n';
import { fold } from '../../app/palette/intents';
import type { PaletteItem } from '../../app/palette/sources';
import { useSettings } from '../../app/store';
import { recordWork } from '../../app/recent';
import { originalTitle } from './originalTitles';
import { openPanel, openWork } from '../../app/workspaceApi';
import { api, inTauri, type TocEntry, type WorkInfo } from '../../ipc/api';
import '../../app/palette/texts';

/** Prefixes that turn the query into a section search; folded, longest first. */
const SECTION_PREFIXES = ['abschnitt', 'rozdzial', 'section', 'dzielo', 'werk', 'work'];
const WORK_LIMIT = 6;
const SECTION_LIMIT = 12;
/** Tables of contents fetched at once while the section index fills. */
const TOC_BATCH = 6;

/** The rest after a section prefix ("work: Kirche" → "Kirche"), or null without one. */
export function sectionQuery(raw: string): string | null {
  const q = raw.trimStart();
  const f = fold(q);
  for (const p of SECTION_PREFIXES) {
    if (!f.startsWith(p)) continue;
    const next = f.charAt(p.length);
    if (next !== ':' && next !== ' ') continue;
    return q.slice(p.length).replace(/^\s*:?\s*/, '').trim();
  }
  return null;
}

const words = (s: string) => fold(s).split(/\s+/).filter(Boolean);
const isStart = (hay: string, i: number) => i === 0 || /[\s\-:,.·(]/.test(hay.charAt(i - 1));

/**
 * Score of a work for `query` (null: no match): title before slug before the original title or
 * edition note ("De Ecclesia") before author.
 */
export function workScore(work: Pick<WorkInfo, 'title' | 'author' | 'slug'> & { edition?: string | null }, query: string): number | null {
  const q = fold(query).trim();
  if (q.length < 2) return null;
  const title = fold(work.title);
  const slug = work.slug.replace(/[-_]+/g, ' ').toLowerCase();
  if (title === q) return 980;
  if (title.startsWith(q)) return 920;
  const at = title.indexOf(q);
  if (at >= 0) return isStart(title, at) ? 860 : 760;
  if (slug === q || slug.startsWith(q)) return 840;
  const edition = fold([originalTitle(work.slug), work.edition].filter(Boolean).join(' · '));
  const ed = edition.indexOf(q);
  if (ed >= 0 && isStart(edition, ed)) return 820;
  const ws = words(q);
  const author = fold(work.author ?? '');
  if (ws.every((w) => title.includes(w))) return 740;
  if (ws.every((w) => `${title} ${author}`.includes(w))) return author.includes(q) ? 700 : 680;
  if (ws.every((w) => slug.includes(w))) return 660;
  return null;
}

/** Works matching `query`, best first; the UI language's editions before the others. */
export function matchWorks(works: readonly WorkInfo[], query: string, lang: UiLang, limit = WORK_LIMIT): { work: WorkInfo; score: number }[] {
  const hits: { work: WorkInfo; score: number }[] = [];
  for (const work of works) {
    const score = workScore(work, query);
    if (score !== null) hits.push({ work, score: score + (work.lang === lang ? 8 : 0) });
  }
  return hits.sort((a, b) => b.score - a.score || a.work.title.localeCompare(b.work.title)).slice(0, limit);
}

export interface SectionHit {
  work: WorkInfo;
  section: TocEntry;
  score: number;
}

/** Sections whose heading (with the work's title) holds every word of `query`, best first. */
export function matchSections(tocs: readonly { work: WorkInfo; sections: readonly TocEntry[] }[], query: string, lang: UiLang, limit = SECTION_LIMIT): SectionHit[] {
  const ws = words(query);
  const q = fold(query).trim();
  if (q.length < 2) return [];
  const hits: SectionHit[] = [];
  for (const { work, sections } of tocs) {
    const title = fold(work.title);
    for (const section of sections) {
      if (!section.title.trim()) continue;
      const heading = fold(section.title);
      let score: number | null = null;
      if (heading === q) score = 960;
      else if (heading.startsWith(q)) score = 900;
      else if (heading.includes(q)) score = isStart(heading, heading.indexOf(q)) ? 840 : 760;
      else if (ws.every((w) => heading.includes(w))) score = 720;
      else if (ws.every((w) => heading.includes(w) || title.includes(w)) && ws.some((w) => heading.includes(w))) score = 640;
      if (score !== null) hits.push({ work, section, score: score + (work.lang === lang ? 8 : 0) - Math.min(section.level, 4) });
    }
  }
  return hits.sort((a, b) => b.score - a.score || a.section.ordinal - b.section.ordinal).slice(0, limit);
}

let catalogue: Promise<WorkInfo[]> | null = null;
/** Tables of contents loaded in this session, and the requests under way (shared by queries). */
const tocs = new Map<number, TocEntry[]>();
const loading = new Map<number, Promise<void>>();

function works(): Promise<WorkInfo[]> {
  catalogue ??= api.listWorks().catch((e: unknown) => {
    catalogue = null;
    throw e;
  });
  return catalogue;
}

/** One work's table of contents; a failed request is not kept (the next query asks again). */
function loadToc(id: number): Promise<void> {
  let p = loading.get(id);
  if (!p) {
    p = api
      .getWorkToc(id)
      .then(
        (t) => void tocs.set(id, t.sections),
        () => undefined,
      )
      .finally(() => loading.delete(id));
    loading.set(id, p);
  }
  return p;
}

/** Tables of contents of every work, fetched once (a few at a time) and kept for the session. */
async function allTocs(list: readonly WorkInfo[], signal?: AbortSignal): Promise<{ work: WorkInfo; sections: TocEntry[] }[]> {
  const missing = list.filter((w) => !tocs.has(w.id));
  for (let i = 0; i < missing.length; i += TOC_BATCH) {
    if (signal?.aborted) break;
    await Promise.all(missing.slice(i, i + TOC_BATCH).map((w) => loadToc(w.id)));
  }
  return list.flatMap((work) => {
    const sections = tocs.get(work.id);
    return sections ? [{ work, sections }] : [];
  });
}

const langTag = (w: WorkInfo) => w.lang.toUpperCase();

/** Palette items for works and (after "work:") their sections. */
export async function workItems(raw: string, signal?: AbortSignal): Promise<PaletteItem[]> {
  if (!inTauri()) return [];
  const lang = useSettings.getState().uiLang;
  const tr = (k: string) => translate(lang, k);
  const sectionText = sectionQuery(raw);
  const query = (sectionText ?? raw).trim();
  if (query.length < 2) return [];
  await new Promise((r) => setTimeout(r, 120));
  if (signal?.aborted) return [];
  const list = await works().catch(() => [] as WorkInfo[]);
  if (signal?.aborted) return [];
  const items: PaletteItem[] = matchWorks(list, query, lang, sectionText !== null ? 3 : WORK_LIMIT).map(({ work, score }) => ({
    id: `work-${work.id}`,
    label: work.author ? `${work.title} – ${work.author}` : work.title,
    hint: `${tr('palette.work')} · ${langTag(work)}`,
    section: 'go',
    // Outside "work:" a title match ranks below a command with the same words, unless the whole title was typed.
    fixedScore: sectionText === null && score < 980 ? score - 100 : score,
    run: () => openWork(work.id),
  }));
  if (sectionText === null) return items;
  const indexed = await allTocs(list, signal);
  if (signal?.aborted) return [];
  for (const { work, section, score } of matchSections(indexed, query, lang)) {
    items.push({
      id: `work-section-${work.id}-${section.id}`,
      label: section.title,
      hint: `${tr('palette.workSection')} · ${work.title} · ${langTag(work)}`,
      section: 'go',
      fixedScore: score + 40,
      run: () => {
        recordWork(work.id, null);
        openPanel('work', { workId: work.id, sectionId: section.id, blockId: null, nav: Date.now() }, { reuse: true });
      },
    });
  }
  return items;
}

export default workItems;
