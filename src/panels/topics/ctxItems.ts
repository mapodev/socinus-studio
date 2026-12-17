/**
 * "Add to Topic Path…" (own topic paths, A7): context-menu items of verses, chapters, work blocks
 * and notes (one entry per own path plus "New Topic Path…"), and the palette action "Add Current
 * Location to Topic Path…", which hands what the active panel shows to the topics panel, where the
 * user picks the path. Loaded with the start bundle (the panel itself is lazy).
 */
import { registerAction } from '../../app/actions';
import { contribute } from '../../app/contextmenu/registry';
import type { DynamicChild, Tr } from '../../app/contextmenu/types';
import '../../app/contextmenu/hooks';
import { translate } from '../../app/i18n';
import { useLinks, useSettings, type LinkGroup } from '../../app/store';
import { useUi } from '../../app/ui';
import { anchorLabel, errorTextNow } from '../../app/userData';
import { getDockApi, openPanel } from '../../app/workspaceApi';
import { api } from '../../ipc/api';
import { topicPathsApi, type StationInput } from '../../ipc/topicpaths';
import { chapterStation, stationOfPanel, verseStation } from './stations';
import './ownTexts';

const tr = (key: string, vars?: Record<string, string | number>) => translate(useSettings.getState().uiLang, key, vars);

type Message = (text: string, error?: boolean) => void;

const notice: Message = (text, error) => useUi.getState().showNotice({ text, error });

/** Adds `station` to path `id` and reports it. */
async function addTo(id: number, station: StationInput, label: string, message: Message): Promise<void> {
  try {
    const p = await topicPathsApi.addStation(id, station);
    message(tr('topics.ctx.added', { ref: label, title: p.title }));
  } catch (e) {
    message(errorTextNow(e), true);
  }
}

/** Asks for a title and creates a path with `station` as its first station. */
function newPathWith(station: StationInput, label: string, message: Message): void {
  useUi.getState().openPrompt({
    title: tr('topics.own.newPrompt'),
    onSubmit: (value) => {
      const title = value.trim().slice(0, 200);
      if (!title) return;
      void topicPathsApi
        .create({ title, stations: [station] })
        .then((p) => {
          message(tr('topics.ctx.added', { ref: label, title: p.title }));
          openPanel('topics', { own: p.id, pathId: null, step: null, nav: Date.now() }, { reuse: true });
        })
        .catch((e: unknown) => message(errorTextNow(e), true));
    },
  });
}

/** Children: one entry per own path, then "New Topic Path…". */
export async function pathChildren(station: StationInput, label: string, trl: Tr, message: Message = notice): Promise<DynamicChild[]> {
  const paths = await topicPathsApi.list().catch(() => []);
  return [
    ...paths.map((p) => ({ label: p.title, run: () => addTo(p.id, station, label, message) })),
    ...(paths.length > 0 ? (['separator'] as const) : []),
    { label: trl('topics.ctx.newPath'), run: () => newPathWith(station, label, message) },
  ];
}

const bibleLabel = (s: StationInput) => (s.range ? anchorLabel({ type: 'bible', version: null, canonFrom: s.range[0], canonTo: s.range[1] }, useSettings.getState().uiLang) : '');

contribute<'verse' | 'verses'>({
  id: 'verse.topicPath',
  kinds: ['verse', 'verses'],
  group: 'mark',
  order: 37,
  label: 'ctx.topicpath.addTo',
  visible: (t) => t.canonIds.length > 0,
  children: (t, trl) => {
    const s = verseStation(t.canonIds)!;
    return pathChildren(s, bibleLabel(s), trl, t.host?.message ?? notice);
  },
});

contribute<'chapter'>({
  id: 'chapter.topicPath',
  kinds: ['chapter'],
  group: 'more',
  order: 32,
  label: 'ctx.topicpath.addTo',
  children: (t, trl) => {
    const s = chapterStation(t.book, t.chapter);
    return pathChildren(s, bibleLabel(s), trl, t.host?.message ?? notice);
  },
});

contribute<'workBlock'>({
  id: 'workBlock.topicPath',
  kinds: ['workBlock'],
  group: 'more',
  order: 32,
  label: 'ctx.topicpath.addTo',
  children: async (t, trl) => {
    let slug = t.slug ?? null;
    let lang = t.lang ?? null;
    if (!slug || !lang) {
      const w = (await api.listWorks().catch(() => [])).find((x) => x.id === t.workId);
      slug = w?.slug ?? null;
      lang = w?.lang ?? null;
    }
    if (!slug || !lang) return [];
    return pathChildren({ kind: 'work', work: { workSlug: slug, lang, blockId: t.blockId } }, t.title, trl, t.message ?? notice);
  },
});

contribute<'note'>({
  id: 'note.topicPath',
  kinds: ['note'],
  group: 'more',
  order: 32,
  label: 'ctx.topicpath.addTo',
  children: (t, trl) => pathChildren({ kind: 'note', target: String(t.documentId), title: t.title.slice(0, 200) }, t.title, trl),
});

/**
 * Palette action "Add Current Location to Topic Path…": the station of the active panel goes to
 * the topics panel, which asks for the path. Called by `installMenuActions` (not at load time:
 * `actions.ts` reaches this file through `workspaceApi` → `registry`).
 */
export function installTopicPathActions(): void {
  registerAction('topicpath-add-here', {
    labelKey: 'topics.action.addHere',
    keywords: 'topic path themenpfad ścieżka tematyczna station add hinzufügen dodaj',
    run: async () => {
      const panel = getDockApi()?.activePanel;
      const kind = panel?.api.component ?? '';
      const params = (panel?.params ?? {}) as Record<string, unknown>;
      const works = kind === 'work' ? await api.listWorks().catch(() => []) : [];
      const station = stationOfPanel(kind, params, {
        passage: (g) => useLinks.getState().passage[(['A', 'B', 'C'].includes(g) ? g : 'A') as LinkGroup],
        workSlug: (id) => {
          const w = works.find((x) => x.id === id);
          return w ? { slug: w.slug, lang: w.lang } : null;
        },
      });
      if (!station) {
        notice(tr('topics.pending.nothing'), true);
        return;
      }
      openPanel('topics', { addStation: station, nav: Date.now() }, { reuse: true });
    },
  });
}
