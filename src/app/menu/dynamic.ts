/**
 * Runtime entries of the menus (editions, recent documents, saved layouts, bookmarks, history,
 * dispute dossiers, library authors and languages, recently read works, panels) and what they do.
 * Lists that come over IPC are kept in `useMenuData` and refreshed on start, when user data
 * changes and whenever a menu of the in-app bar opens.
 */
import { create } from 'zustand';
import { canonId } from '../../core/bibleref';
import { groupByLanguage, languageName } from '../../core/editions';
import { api, inTauri, listenUserDataChanged, userApi, type HistoryEntry, type NoteDocumentSummary, type UserDataArea, type VersionInfo, type WorkInfo } from '../../ipc/api';
import { createAutosave } from '../autosave';
import { bookmarksApi, type BookmarkCategory, type BookmarkEntry, type MenuBookmarks } from '../../ipc/bookmarks';
import { PANELS, panelDef } from '../../panels/registry';
import { dossierById, dossierGroups } from '../../panels/slides/dossiers';
import { translate, type UiLang } from '../i18n';
import { listSaved } from '../layouts';
import { loadRecentWorks } from '../recent';
import { useLinks, useSettings } from '../store';
import { anchorLabel, anchorPassage } from '../userData';
import { getDockApi, openDocument, openDossier, openPanel, openWork } from '../workspaceApi';
import type { DynamicSource } from './model';
import { useMenuContext, type DynEntry } from './state';
import { focusWindow, movePanelToWindow, otherWindows, useWindows, windowLabel } from '../windows/workspace';
import { currentLabel } from '../../ipc/windows';
import { linkTargets, recentSessions } from '../sessions/model';
import { linkWith, openSession, unlink, useSession } from '../sessions/sessions';
import { changeSaved, recordLayoutChange } from '../undo/handlers/layout';

const RECENT_DOCS = 12;
const BOOKMARKS = 25;
/** Category submenus in Go ▸ Bookmarks; beyond that "All Bookmarks…" opens the panel. */
const BOOKMARK_GROUPS = 30;
const HISTORY = 15;

export interface MenuData {
  versions: VersionInfo[];
  works: WorkInfo[];
  docs: NoteDocumentSummary[];
  /** The menu's slice of the bookmarks (`bookmarks_menu`), not all of them. */
  bookmarks: BookmarkEntry[];
  /** Bookmarks were left out of `bookmarks` (more categories or loose ones than the menu shows). */
  bookmarksMore: boolean;
  bookmarkCategories: BookmarkCategory[];
  history: HistoryEntry[];
  /** Bumped when saved layouts or the dock change (both live outside zustand). */
  tick: number;
}

export const useMenuData = create<MenuData>()(() => ({ versions: [], works: [], docs: [], bookmarks: [], bookmarksMore: false, bookmarkCategories: [], history: [], tick: 0 }));

export function bumpMenuData(): void {
  useMenuData.setState((s) => ({ tick: s.tick + 1 }));
}

let loadingStatic = false;

/** The user-data lists of the menus, reloaded separately. */
export type MenuPart = 'docs' | 'bookmarks' | 'history';
const ALL_PARTS: readonly MenuPart[] = ['docs', 'bookmarks', 'history'];

/** The menu lists a change of `area` touches (most areas touch none). */
export function menuPartsOf(area: UserDataArea): readonly MenuPart[] {
  switch (area) {
    case 'all':
      return ALL_PARTS;
    case 'documents':
      return ['docs'];
    case 'bookmarks':
      return ['bookmarks'];
    case 'history':
      return ['history'];
    default:
      return [];
  }
}

/** Reloads the lists from the backend (versions and works once, the given user-data lists every time). */
export async function refreshMenuData(parts: readonly MenuPart[] = ALL_PARTS): Promise<void> {
  if (!inTauri()) return;
  const s = useMenuData.getState();
  if (!loadingStatic && (s.versions.length === 0 || s.works.length === 0)) {
    loadingStatic = true;
    const [versions, works] = await Promise.all([api.listVersions().catch(() => []), api.listWorks().catch(() => [])]);
    useMenuData.setState({ versions, works });
    loadingStatic = false;
  }
  const loads: Promise<void>[] = [];
  if (parts.includes('docs')) {
    loads.push(userApi.listDocuments({ limit: RECENT_DOCS }).then((docs) => useMenuData.setState({ docs }), () => useMenuData.setState({ docs: [] })));
  }
  if (parts.includes('bookmarks')) {
    loads.push(
      Promise.all([
        bookmarksApi.menu(BOOKMARKS, BOOKMARK_GROUPS).catch((): MenuBookmarks => ({ bookmarks: [], more: false })),
        bookmarksApi.categories().catch(() => [] as BookmarkCategory[]),
      ]).then(([menu, bookmarkCategories]) => useMenuData.setState({ bookmarks: menu.bookmarks, bookmarksMore: menu.more, bookmarkCategories })),
    );
  }
  if (parts.includes('history')) {
    loads.push(userApi.listHistory(HISTORY * 3).then((history) => useMenuData.setState({ history }), () => useMenuData.setState({ history: [] })));
  }
  await Promise.all(loads);
}

/** Change events within this long are reloaded together (autosave and history write in bursts). */
export const MENU_COALESCE_MS = 1000;

/**
 * Collects the menu lists touched by change events and reloads them together once the events
 * pause (`delay`), at the latest `3 × delay` after the first one.
 */
export function createMenuRefresher(reload: (parts: readonly MenuPart[]) => void, delay = MENU_COALESCE_MS, timers?: Parameters<typeof createAutosave>[1]): { onChange: (area: UserDataArea) => void; stop: () => void } {
  const due = new Set<MenuPart>();
  // the autosave timer doubles as the coalescing timer (debounce with a maximum wait)
  const timer = createAutosave(
    () => {
      const parts = [...due];
      due.clear();
      if (parts.length > 0) reload(parts);
    },
    timers,
    delay,
    delay * 3,
  );
  return {
    onChange: (area) => {
      const parts = menuPartsOf(area);
      if (parts.length === 0) return;
      for (const p of parts) due.add(p);
      timer.touch();
    },
    stop: () => timer.cancel(),
  };
}

/** Keeps the lists current while the app runs; returns the cleanup. */
export function startMenuData(): () => void {
  if (!inTauri()) return () => undefined;
  void refreshMenuData();
  const refresher = createMenuRefresher((parts) => void refreshMenuData(parts));
  let unlisten: (() => void) | null = null;
  let alive = true;
  void listenUserDataChanged(refresher.onChange).then((u) => {
    if (alive) unlisten = u;
    else u();
  });
  return () => {
    alive = false;
    refresher.stop();
    unlisten?.();
  };
}

const tr = (lang: UiLang, key: string) => translate(lang, key);

/** The entries of a dynamic source in the UI language. */
export function dynamicEntries(source: DynamicSource, lang: UiLang, data: MenuData = useMenuData.getState()): DynEntry[] {
  switch (source) {
    case 'editions': {
      const ctx = useMenuContext.getState();
      const current = ctx.activeKind === 'reader' && ctx.readerVersion ? ctx.readerVersion : useSettings.getState().defaultVersion;
      return groupByLanguage(data.versions, lang).map((g) => ({
        id: `edition-group:${g.lang}`,
        label: g.name,
        items: g.versions.map((v) => ({ id: `edition:${v.code}`, label: `${v.title} (${v.code})`, checked: v.code === current, radio: true })),
      }));
    }
    case 'recentDocs':
      return [...data.docs]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, RECENT_DOCS)
        .map((d) => ({ id: `doc:${d.kind}:${d.id}`, label: d.title.trim() || tr(lang, 'notes.untitled') }));
    case 'savedLayouts':
      return listSaved().map((l) => ({ id: `layout:${l.name}`, label: l.name }));
    case 'deleteLayouts':
      return listSaved().map((l) => ({ id: `layout-delete:${l.name}`, label: l.name }));
    case 'bookmarks': {
      // One submenu per category (newest first in each), then the bookmarks without category.
      const entry = (b: BookmarkEntry): DynEntry => ({ id: `bookmark:${b.id}`, label: b.label.trim() || anchorLabel(b.anchor, lang) });
      const byCategory = new Map<number | null, BookmarkEntry[]>();
      const known = new Set(data.bookmarkCategories.map((c) => c.id));
      for (const b of data.bookmarks) {
        const k = b.categoryId != null && known.has(b.categoryId) ? b.categoryId : null;
        byCategory.set(k, [...(byCategory.get(k) ?? []), b]);
      }
      const filled = data.bookmarkCategories.filter((c) => byCategory.has(c.id));
      const groups: DynEntry[] = filled.slice(0, BOOKMARK_GROUPS).map((c) => ({
        id: `bookmark-category:${c.id}`,
        label: c.name,
        items: byCategory.get(c.id)!.slice(0, BOOKMARKS).map(entry),
      }));
      const loose = byCategory.get(null) ?? [];
      const more = data.bookmarksMore || filled.length > BOOKMARK_GROUPS || loose.length > BOOKMARKS;
      const all: DynEntry[] = more ? [{ id: 'bookmarks-all:', label: `${tr(lang, 'menu.all-bookmarks')}${lang === 'de' ? ' …' : '…'}` }] : [];
      return [...groups, ...loose.slice(0, BOOKMARKS).map(entry), ...all];
    }
    case 'history': {
      const seen = new Set<string>();
      const out: DynEntry[] = [];
      for (const h of data.history) {
        const a = h.anchor;
        const work = a.type === 'work' ? data.works.find((w) => w.slug === a.workSlug && w.lang === a.lang) : undefined;
        const label = work?.title ?? anchorLabel(a, lang);
        if (seen.has(label)) continue;
        seen.add(label);
        out.push({ id: `history:${h.id}`, label });
        if (out.length >= HISTORY) break;
      }
      return out;
    }
    case 'dossiers':
      return dossierGroups(lang)
        .filter((g) => g.dossiers.length > 0)
        .map((g) => ({ id: `dossier-group:${g.id}`, label: g.title, items: g.dossiers.map((d) => ({ id: `dossier:${d.id}`, label: `${d.title} · ${d.label}` })) }));
    case 'authors': {
      const authors = [...new Set(data.works.map((w) => w.author ?? '').filter(Boolean))].sort((a, b) => a.localeCompare(b));
      return authors.map((a) => ({ id: `author:${a}`, label: a }));
    }
    case 'workLangs': {
      const langs = [...new Set(data.works.map((w) => w.lang))];
      return groupByLanguage(
        langs.map((l) => ({ lang: l })),
        lang,
      ).map((g) => ({ id: `work-lang:${g.lang}`, label: `${languageName(g.lang)} (${data.works.filter((w) => w.lang === g.lang).length})` }));
    }
    case 'recentWorks':
      return loadRecentWorks().flatMap((r) => {
        const w = data.works.find((x) => x.id === r.workId);
        return w ? [{ id: `work:${w.id}:${r.blockId ?? ''}`, label: w.author ? `${w.title} · ${w.author}` : w.title }] : [];
      });
    case 'openPanels': {
      const d = getDockApi();
      if (!d) return [];
      const active = d.activePanel?.id;
      return d.panels.map((p) => ({ id: `focus:${p.id}`, label: p.title ?? p.api.component, checked: p.id === active, radio: true }));
    }
    case 'windows': {
      const self = currentLabel();
      const app = tr(lang, 'app.name');
      return useWindows.getState().list.map((w) => ({ id: `window:${w.label}`, label: windowLabel(w, app), checked: w.label === self, radio: true }));
    }
    case 'moveTargets': {
      const app = tr(lang, 'app.name');
      return otherWindows().map((w) => ({ id: `move-to:${w.label}`, label: windowLabel(w, app) }));
    }
    case 'sessions': {
      const s = useSession.getState();
      return recentSessions(s.list, s.id).map((x) => {
        const name = x.name.trim() || tr(lang, 'session.untitled');
        return { id: `session:${x.id}`, label: x.window ? `${name} · ${tr(lang, 'session.openNow')}` : name };
      });
    }
    case 'linkTargets': {
      const s = useSession.getState();
      const mine = s.linkedTo ?? s.id;
      const seen = new Set<string>();
      const targets = linkTargets(s.list, s.id).filter((t) => t.channel !== s.id && !seen.has(t.channel) && seen.add(t.channel));
      if (targets.length === 0) return [];
      return [
        { id: 'link:', label: tr(lang, 'session.independent'), checked: mine === s.id, radio: true },
        ...targets.map((t) => ({ id: `link:${t.channel}`, label: t.session.name.trim() || tr(lang, 'session.untitled'), checked: mine === t.channel, radio: true })),
      ];
    }
    case 'allPanels':
      return PANELS.filter((p) => p.id !== 'share')
        .map((p) => ({ id: `open:${p.id}`, label: tr(lang, p.titleKey) }))
        .sort((a, b) => a.label.localeCompare(b.label, lang));
  }
}

/** Runs a runtime entry ("edition:KJV", "doc:study:12", "focus:reader-main" …). */
export function runDynamic(id: string): void {
  const i = id.indexOf(':');
  if (i < 0) return;
  const kind = id.slice(0, i);
  const key = id.slice(i + 1);
  const data = useMenuData.getState();
  switch (kind) {
    case 'edition': {
      // The active reader switches its edition (it listens for this id); otherwise the default Bible changes.
      if (useMenuContext.getState().activeKind !== 'reader') useSettings.getState().setDefaultVersion(key);
      return;
    }
    case 'doc': {
      const [docKind, docId] = key.split(':');
      openDocument(Number(docId), docKind === 'study' ? 'study' : docKind === 'sermon' ? 'sermon' : 'note');
      return;
    }
    case 'layout': {
      const saved = listSaved().find((l) => l.name === key);
      const d = getDockApi();
      if (saved && d) recordLayoutChange('undo.layout.apply', (api) => api.fromJSON(saved.json), { name: key });
      return;
    }
    case 'layout-delete':
      changeSaved(key, null);
      return;
    case 'bookmarks-all':
      openPanel('bookmarks', { tab: 'bookmarks', nav: Date.now() }, { reuse: true });
      return;
    case 'bookmark':
    case 'history': {
      const entry = kind === 'bookmark' ? data.bookmarks.find((b) => String(b.id) === key) : data.history.find((h) => String(h.id) === key);
      const a = entry?.anchor;
      if (!a) return;
      if (a.type === 'bible') {
        const p = anchorPassage(a);
        useLinks.getState().setPassage('A', p);
        openPanel('reader', a.version ? { version: a.version } : {}, { reuse: true });
      } else {
        const w = data.works.find((x) => x.slug === a.workSlug && x.lang === a.lang);
        if (w) openWork(w.id, a.blockId);
      }
      return;
    }
    case 'dossier': {
      if (dossierById(key, useSettings.getState().uiLang)) openDossier(key);
      return;
    }
    case 'author':
      openPanel('library', { author: key, lang: '', nav: Date.now() }, { reuse: true });
      return;
    case 'work-lang':
      openPanel('library', { author: '', lang: key, nav: Date.now() }, { reuse: true });
      return;
    case 'work': {
      const [workId, blockId] = key.split(':');
      openWork(Number(workId), blockId ? Number(blockId) : undefined);
      return;
    }
    case 'focus':
      getDockApi()?.getPanel(key)?.api.setActive();
      return;
    case 'open':
      if (panelDef(key)) openPanel(key, {}, { reuse: true });
      return;
    case 'window':
      focusWindow(key);
      return;
    case 'move-to':
      void movePanelToWindow(key);
      return;
    case 'session':
      openSession(key);
      return;
    case 'link':
      if (key) linkWith(key);
      else unlink();
      return;
  }
}

/** Canon ID of the group-A passage (start verse, or verse 1). */
export function currentCanon(): number {
  const p = useLinks.getState().passage.A;
  return canonId({ book: p.book, chapter: p.chapter, verse: p.verse ?? 1 });
}
