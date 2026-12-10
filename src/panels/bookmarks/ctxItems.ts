/**
 * Context-menu items of the bookmarks feature (verse and chapter menus: "Add Bookmark to ▸ category")
 * and the helpers other modules use to file a bookmark into a category. Loaded with the start
 * bundle (the panel itself is lazy).
 */
import { registerAction } from '../../app/actions';
import { contribute } from '../../app/contextmenu/registry';
import type { ChapterTarget, DynamicChild, Tr, VerseTarget } from '../../app/contextmenu/types';
import { translate } from '../../app/i18n';
import { useSettings } from '../../app/store';
import { useUi } from '../../app/ui';
import { anchorLabel, errorTextNow } from '../../app/userData';
import { openPanel } from '../../app/workspaceApi';
import { MARK_COLORS, type Anchor } from '../../ipc/api';
import { bookmarksApi, MAX_CATEGORY_NAME } from '../../ipc/bookmarks';
import './texts';

const tr = (key: string, vars?: Record<string, string | number>) => translate(useSettings.getState().uiLang, key, vars);

/** Opens the bookmarks panel with the bookmark's editor open (category, label, note). */
export function editBookmark(id: number): void {
  openPanel('bookmarks', { tab: 'bookmarks', edit: id, nav: Date.now() }, { reuse: true });
}

/**
 * Go menu: "All Bookmarks…" and "All Visited Places…" open the panel on the matching tab. Called by
 * `installMenuActions`, not at load time: `actions.ts` reaches this file through `workspaceApi` →
 * `registry`, so a top-level call could run before its action map exists.
 */
export function installBookmarkActions(): void {
  registerAction('all-bookmarks', {
    labelKey: 'menu.all-bookmarks',
    keywords: 'bookmarks lesezeichen zakładki categories kategorien',
    run: () => openPanel('bookmarks', { tab: 'bookmarks', nav: Date.now() }, { reuse: true }),
  });
  registerAction('all-visited', {
    labelKey: 'menu.all-visited',
    keywords: 'recently visited zuletzt besucht ostatnio odwiedzone places stellen',
    run: () => openPanel('bookmarks', { tab: 'recent', nav: Date.now() }, { reuse: true }),
  });
}

/** Asks for a name and creates a category in the next palette colour (nothing if cancelled). */
export function promptNewCategory(onCreated: (id: number, name: string) => void, onError?: (e: unknown) => void): void {
  useUi.getState().openPrompt({
    title: tr('bookmarks.newCategory'),
    onSubmit: (value) => {
      const name = value.trim().slice(0, MAX_CATEGORY_NAME);
      if (!name) return;
      void bookmarksApi
        .categories()
        .then((list) => bookmarksApi.createCategory(name, MARK_COLORS[list.length % MARK_COLORS.length]!))
        .then((c) => onCreated(c.id, c.name))
        .catch((e: unknown) => onError?.(e));
    },
  });
}

/** Children "category … · No category · New category…" that file `anchor` on click. */
async function categoryChildren(anchor: Anchor, trl: Tr, message?: (text: string, error?: boolean) => void): Promise<DynamicChild[]> {
  const lang = useSettings.getState().uiLang;
  const ref = anchorLabel(anchor, lang);
  const cats = await bookmarksApi.categories().catch(() => []);
  // "No category" is an explicit choice: an existing bookmark leaves its category.
  const add = (categoryId: number | null, name: string | null) => async () => {
    try {
      const { outcome } = await bookmarksApi.addTo(anchor, '', categoryId);
      const category = name ?? '';
      const key =
        outcome === 'added'
          ? name ? 'bookmarks.addedTo' : 'bookmarks.added'
          : outcome === 'moved'
            ? name ? 'bookmarks.movedTo' : 'bookmarks.movedOut'
            : name ? 'bookmarks.alreadyIn' : 'bookmarks.alreadyNone';
      message?.(trl(key, { ref, category }));
    } catch (e) {
      message?.(errorTextNow(e), true);
    }
  };
  return [
    ...cats.map((c) => ({ label: c.name, run: add(c.id, c.name) })),
    { label: trl('bookmarks.none'), run: add(null, null) },
    'separator',
    {
      label: trl('ctx.bookmark.newCategory'),
      run: () => promptNewCategory((id, name) => void add(id, name)(), (e) => message?.(errorTextNow(e), true)),
    },
  ];
}

const verseAnchor = (t: VerseTarget): Anchor => ({ type: 'bible', version: null, canonFrom: t.canonIds[0]!, canonTo: t.canonIds[t.canonIds.length - 1]! });
const chapterAnchor = (t: ChapterTarget): Anchor => {
  const base = t.book * 1_000_000 + t.chapter * 1_000;
  return { type: 'bible', version: null, canonFrom: base + 1, canonTo: base + Math.max(1, t.verseCount) };
};

contribute<'verse' | 'verses'>({
  id: 'verse.bookmarkTo',
  kinds: ['verse', 'verses'],
  group: 'mark',
  order: 41,
  label: 'ctx.bookmark.addTo',
  visible: (t) => t.canonIds.length > 0,
  children: (t, trl) => categoryChildren(verseAnchor(t), trl, t.host?.message),
});

contribute<'chapter'>({
  id: 'chapter.bookmarkTo',
  kinds: ['chapter'],
  group: 'more',
  order: 31,
  label: 'ctx.bookmark.addTo',
  children: (t, trl) => categoryChildren(chapterAnchor(t), trl, t.host?.message),
});
