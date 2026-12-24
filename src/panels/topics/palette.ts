/**
 * Topic paths in the one box (PLAN-1.0.0 §4.2 PT1): the curated paths by title (any language) or
 * question (UI language), and the user's own paths by title. Loaded on the first query
 * (`src/app/palette/featureSources.ts`), so `topics.json` stays out of the start chunk.
 */
import { translate, type UiLang } from '../../app/i18n';
import { fold } from '../../app/palette/intents';
import type { PaletteItem } from '../../app/palette/sources';
import { useSettings } from '../../app/store';
import { openPanel } from '../../app/workspaceApi';
import { inTauri } from '../../ipc/api';
import { topicPathsApi, type OwnPathSummary } from '../../ipc/topicpaths';
import { matchPaths } from './topics';
import './texts';
// `palette.topic` (shared with the persons source).
import '../persons/texts';
import '../../app/palette/texts';

let own: { at: number; list: OwnPathSummary[] } | null = null;

/** The user's own paths, re-read at most every 10 s while typing. */
async function ownPaths(): Promise<OwnPathSummary[]> {
  if (!inTauri()) return [];
  if (!own || Date.now() - own.at > 10_000) own = { at: Date.now(), list: await topicPathsApi.list() };
  return own.list;
}

/** Curated paths matching `query` (no IPC). */
export function curatedTopicItems(query: string, lang: UiLang): PaletteItem[] {
  return matchPaths(query, lang).map((path, n) => ({
    id: `topic-${path.id}`,
    label: path.title[lang],
    hint: translate(lang, 'palette.topic'),
    section: 'go' as const,
    fixedScore: 690 - n,
    run: () => openPanel('topics', { pathId: path.id, own: null, step: null }, { reuse: true }),
  }));
}

/** Own paths whose title holds every word of `query`. */
export function ownTopicItems(list: readonly OwnPathSummary[], query: string, lang: UiLang): PaletteItem[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (fold(query).trim().length < 2) return [];
  return list
    .filter((p) => words.every((w) => fold(p.title).includes(w)))
    .slice(0, 5)
    .map((p, n) => ({
      id: `own-topic-${p.id}`,
      label: p.title,
      hint: translate(lang, 'palette.ownTopic'),
      section: 'go' as const,
      fixedScore: 700 - n,
      run: () => openPanel('topics', { own: p.id, pathId: null, step: null }, { reuse: true }),
    }));
}

export async function topicItems(raw: string): Promise<PaletteItem[]> {
  const lang = useSettings.getState().uiLang;
  const q = raw.trim();
  if (q.length < 2) return [];
  const list = await ownPaths().catch(() => [] as OwnPathSummary[]);
  return [...ownTopicItems(list, q, lang), ...curatedTopicItems(q, lang)];
}

export default topicItems;
