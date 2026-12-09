/**
 * Bookmarks panel (V030-PLAN F1, MyBible bookmarks): categories with colour dots and counts, a
 * sortable and searchable list with label, note, preview and date, multi-select move/delete, drag
 * onto a category, manual order by drag; second tab "Recently visited". Previews are resolved only
 * for free Bible text; protected anchors show the reference. Every change is undoable (⌘Z).
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { inTauri, userApi, type ResolvedQuote } from '../../ipc/api';
import { bookmarksApi, type BookmarkCategory, type BookmarkEntry, type BookmarkSort } from '../../ipc/bookmarks';
import { useSettings, type LinkGroup } from '../../app/store';
import { useT } from '../../app/i18n';
import { formatKeys } from '../../app/actions';
import { errorText, useUserData } from '../../app/userData';
import { MeasuredList, type MeasuredListHandle } from '../../app/virtual/MeasuredList';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import { CategoryList, drag } from './CategoryList';
import { RecentList } from './RecentList';
import { filterBookmarks, moveBefore, moveBy, sortBookmarks, type CategorySel } from './model';
import { anchorTitle, openAnchor, previewable, useCatalog, type Catalog } from './nav';
import './texts';
import './bookmarks.css';

type Tab = 'bookmarks' | 'recent';
const TABS: readonly Tab[] = ['bookmarks', 'recent'];
const SORT_KEY = 'sozzini.bookmarks.sort';
const SORTS: readonly BookmarkSort[] = ['manual', 'canon', 'date'];
/** Anchors per `resolveQuotes` call (the command accepts at most 50). */
const RESOLVE_BATCH = 50;

function loadSort(): BookmarkSort {
  try {
    const v = localStorage.getItem(SORT_KEY);
    return SORTS.includes(v as BookmarkSort) ? (v as BookmarkSort) : 'manual';
  } catch {
    return 'manual';
  }
}

export function BookmarksPanel(props: PanelProps) {
  const t = useT();
  const [group] = usePanelGroup(props);
  const tab: Tab = props.params.tab === 'recent' ? 'recent' : 'bookmarks';
  const setTab = (next: Tab) => props.api.updateParameters({ ...props.params, tab: next });
  const catalog = useCatalog();
  const base = useId();
  const tabId = (id: Tab) => `${base}-tab-${id}`;
  // Tabs: ←/→ (and Home/End) switch and move the focus (automatic activation).
  const tabKey = (e: React.KeyboardEvent) => {
    const i = TABS.indexOf(tab);
    const next = { ArrowRight: TABS[(i + 1) % TABS.length], ArrowLeft: TABS[(i + TABS.length - 1) % TABS.length], Home: TABS[0], End: TABS[TABS.length - 1] }[e.key];
    if (!next) return;
    e.preventDefault();
    setTab(next);
    document.getElementById(tabId(next))?.focus();
  };
  return (
    <div className="panel bookmarks-panel">
      <PanelHeader props={props}>
        <span className="panel-title">{t('panel.bookmarks')}</span>
        <div className="bm-tabs" role="tablist" aria-label={t('panel.bookmarks')} onKeyDown={tabKey}>
          {TABS.map((id) => (
            <button
              key={id}
              id={tabId(id)}
              type="button"
              role="tab"
              aria-selected={tab === id}
              aria-controls={`${base}-panel`}
              tabIndex={tab === id ? 0 : -1}
              onClick={() => setTab(id)}
            >
              {t(`bookmarks.tab.${id}`)}
            </button>
          ))}
        </div>
      </PanelHeader>
      <div className="bm-tabpanel" role="tabpanel" id={`${base}-panel`} aria-labelledby={tabId(tab)}>
        {tab === 'recent' ? (
          <RecentList group={group} catalog={catalog} />
        ) : (
          <BookmarkTab group={group} catalog={catalog} edit={typeof props.params.edit === 'number' ? props.params.edit : null} nav={props.params.nav} />
        )}
      </div>
    </div>
  );
}

function BookmarkTab({ group, catalog, edit, nav }: { group: LinkGroup | null; catalog: Catalog; edit: number | null; nav: unknown }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const defaultVersion = useSettings((s) => s.defaultVersion);
  const [sel, setSel] = useState<CategorySel>({ kind: 'all' });
  const [query, setQuery] = useState('');
  const [sort, setSortState] = useState<BookmarkSort>(loadSort);
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [anchorRow, setAnchorRow] = useState<number | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  /** Row before which a drag would drop (`-1` = the end zone). */
  const [dropTarget, setDropTarget] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  /** Row with the tab stop (roving focus); the first row when unset. */
  const [active, setActive] = useState<number | null>(null);
  const rowEls = useRef(new Map<number, HTMLElement>());
  const [error, setError] = useState<string | null>(null);
  const [previews, setPreviews] = useState<Record<number, ResolvedQuote>>({});
  const listHandle = useRef<MeasuredListHandle>(null);

  const all = useUserData(() => (inTauri() ? bookmarksApi.list({}, 'manual') : Promise.resolve([] as BookmarkEntry[])), ['bookmarks'], []);
  const cats = useUserData(() => (inTauri() ? bookmarksApi.categories() : Promise.resolve([] as BookmarkCategory[])), ['bookmarks'], []);
  const categories = cats.data ?? [];
  const catById = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

  const refOf = useCallback((b: BookmarkEntry) => anchorTitle(b.anchor, uiLang, catalog.works), [uiLang, catalog.works]);
  const list = useMemo(() => filterBookmarks(sortBookmarks(all.data ?? [], sort), sel, query, refOf), [all.data, sort, sel, query, refOf]);

  // A category that no longer exists (deleted, undone creation) falls back to "All".
  useEffect(() => {
    if (sel.kind === 'category' && cats.data && !catById.has(sel.id)) setSel({ kind: 'all' });
  }, [sel, cats.data, catById]);
  // Selection keeps only rows that still exist.
  useEffect(() => {
    const ids = new Set((all.data ?? []).map((b) => b.id));
    setSelected((s) => ([...s].every((id) => ids.has(id)) ? s : new Set([...s].filter((id) => ids.has(id)))));
  }, [all.data]);

  // "Choose category…" (⌘D toast): open the editor of that bookmark.
  useEffect(() => {
    if (edit == null) return;
    setSel({ kind: 'all' });
    setQuery('');
    setEditing(edit);
    setSelected(new Set([edit]));
  }, [edit, nav]);
  useEffect(() => {
    if (editing == null) return;
    const i = list.findIndex((b) => b.id === editing);
    if (i >= 0) listHandle.current?.scrollToIndex(i, 'nearest');
  }, [editing, list]);

  const act = useCallback(
    async (fn: () => Promise<unknown>) => {
      try {
        setError(null);
        await fn();
      } catch (e) {
        setError(errorText(e, t));
      }
    },
    [t],
  );

  const setSort = (s: BookmarkSort) => {
    setSortState(s);
    try {
      localStorage.setItem(SORT_KEY, s);
    } catch {
      // Only a preference.
    }
  };

  // Previews of free Bible text for the rendered rows, at most 50 per call.
  const [range, setRange] = useState<[number, number]>([0, 0]);
  const onRange = useCallback((first: number, last: number) => setRange((r) => (r[0] === first && r[1] === last ? r : [first, last])), []);
  const requested = useRef(new Set<number>());
  const listKey = list.map((b) => `${b.id}:${b.anchor.type === 'bible' ? `${b.anchor.canonFrom}-${b.anchor.canonTo}-${b.anchor.version ?? ''}` : ''}`).join(',');
  useEffect(() => {
    requested.current = new Set();
    setPreviews({});
  }, [defaultVersion, catalog.versions]);
  useEffect(() => {
    const batch = list
      .slice(range[0], range[1])
      .filter((b) => !requested.current.has(b.id) && previewable(b.anchor, defaultVersion, catalog.versions))
      .slice(0, RESOLVE_BATCH);
    if (batch.length === 0) return;
    let alive = true;
    const id = window.setTimeout(() => {
      for (const b of batch) requested.current.add(b.id);
      userApi
        .resolveQuotes(
          batch.map((b) => b.anchor),
          defaultVersion,
        )
        .then((qs) => {
          if (!alive) return;
          setPreviews((prev) => {
            const next = { ...prev };
            batch.forEach((b, i) => {
              const q = qs[i];
              if (q && !q.error && !q.protected) next[b.id] = q;
            });
            return next;
          });
        })
        .catch(() => undefined);
    }, 60);
    return () => {
      alive = false;
      window.clearTimeout(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listKey, range, defaultVersion, catalog.versions]);

  const click = (e: React.MouseEvent, b: BookmarkEntry, i: number) => {
    if (e.shiftKey && anchorRow != null) {
      const from = list.findIndex((x) => x.id === anchorRow);
      const [lo, hi] = from < 0 ? [i, i] : [Math.min(from, i), Math.max(from, i)];
      setSelected(new Set(list.slice(lo, hi + 1).map((x) => x.id)));
      return;
    }
    if (e.metaKey || e.ctrlKey) {
      setSelected((s) => {
        const next = new Set(s);
        if (next.has(b.id)) next.delete(b.id);
        else next.add(b.id);
        return next;
      });
    } else setSelected(new Set([b.id]));
    setAnchorRow(b.id);
  };

  const selectedIds = list.filter((b) => selected.has(b.id)).map((b) => b.id);
  const moveTo = (ids: number[], categoryId: number | null) => act(() => bookmarksApi.move(ids, categoryId));
  const remove = (ids: number[]) =>
    act(async () => {
      await bookmarksApi.remove(ids);
      setSelected(new Set());
    });
  const reorder = (order: number[]) => act(() => bookmarksApi.reorder(order));
  const single = selectedIds.length === 1 ? list.find((b) => b.id === selectedIds[0]) : undefined;
  const tabStop = active != null && list.some((b) => b.id === active) ? active : list[0]?.id;

  /** Moves the focus to row `i` (scrolling it into the rendered window first). */
  const focusRow = (i: number) => {
    const b = list[Math.max(0, Math.min(list.length - 1, i))];
    if (b) focusId(b.id, list.indexOf(b));
  };

  /** Focuses the row of bookmark `id` at `index` (by id, so it also works for a new order). */
  const focusId = (id: number, index: number) => {
    setActive(id);
    listHandle.current?.scrollToIndex(index, 'nearest');
    let tries = 0;
    const attempt = () => {
      const el = rowEls.current.get(id);
      if (el) el.focus();
      else if (tries++ < 5) requestAnimationFrame(attempt);
    };
    requestAnimationFrame(attempt);
  };

  // Listbox keys: ↑/↓/Home/End move the focus (Shift extends the selection), Space selects,
  // Alt+↑/↓ moves the selected bookmarks (own order), Enter opens, F2 edits, Delete deletes.
  const rowKey = (e: React.KeyboardEvent, b: BookmarkEntry, i: number) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    const ids = selected.has(b.id) ? selectedIds : [b.id];
    if (step && e.altKey) {
      e.preventDefault();
      if (sort !== 'manual') {
        setError(t('bookmarks.reorderManual'));
        return;
      }
      const order = list.map((x) => x.id);
      const next = moveBy(order, ids, step);
      if (next.some((id, k) => id !== order[k])) {
        void reorder(next).then(() => focusId(b.id, next.indexOf(b.id)));
      }
      return;
    }
    const target = step ? i + step : e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : null;
    if (target != null) {
      e.preventDefault();
      const to = Math.max(0, Math.min(list.length - 1, target));
      if (e.shiftKey) {
        const from = list.findIndex((x) => x.id === (anchorRow ?? b.id));
        const [lo, hi] = [Math.min(from < 0 ? i : from, to), Math.max(from < 0 ? i : from, to)];
        setSelected(new Set(list.slice(lo, hi + 1).map((x) => x.id)));
        if (anchorRow == null) setAnchorRow(b.id);
      }
      focusRow(to);
      return;
    }
    if (e.key === ' ') {
      e.preventDefault();
      setSelected((s) => {
        const next = new Set(s);
        if (next.has(b.id)) next.delete(b.id);
        else next.add(b.id);
        return next;
      });
      setAnchorRow(b.id);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      openAnchor(b.anchor, group, catalog.works);
    } else if (e.key === 'F2') {
      e.preventDefault();
      setEditing(b.id);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      void remove(ids);
    } else if (e.key === 'Escape' && selected.size > 0) {
      e.preventDefault();
      setSelected(new Set());
    }
  };

  const startDrag = (e: React.DragEvent, ids: number[]) => {
    // WebKit starts a drag only with some data; the ids travel in `drag` (hidden during dragover).
    e.dataTransfer.setData('text/plain', '');
    e.dataTransfer.effectAllowed = 'move';
    drag.current = { kind: 'bookmarks', ids };
    setDragging(true);
  };
  const endDrag = () => {
    drag.current = null;
    setDragging(false);
    setDropTarget(null);
  };
  /** Drop target props of a row (`before` = its id) or of the end zone (`null`). */
  const dropBefore = (before: number | null) => ({
    onDragOver: (e: React.DragEvent) => {
      if (sort !== 'manual' || drag.current?.kind !== 'bookmarks') return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      setDropTarget(before ?? -1);
    },
    onDragLeave: () => setDropTarget((x) => (x === (before ?? -1) ? null : x)),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      const d = drag.current;
      endDrag();
      if (d?.kind !== 'bookmarks' || (before != null && d.ids.includes(before))) return;
      void reorder(moveBefore(list.map((x) => x.id), d.ids, before));
    },
  });

  const total = all.data?.length ?? 0;
  const keysHint = t('bookmarks.keysHint', { move: `${formatKeys('alt+arrowup')} ${formatKeys('alt+arrowdown')}` });
  const uncategorized = (all.data ?? []).filter((b) => b.categoryId == null).length;
  const dateText = (ms: number) => new Date(ms).toLocaleDateString(uiLang, { day: 'numeric', month: 'short', year: 'numeric' });

  return (
    <div className="bm-layout">
      <CategoryList categories={categories} total={total} uncategorized={uncategorized} sel={sel} onSelect={setSel} onDropBookmarks={(ids, c) => void moveTo(ids, c)} act={act} />
      <section className="bm-main">
        <div className="bm-toolbar">
          <input
            type="search"
            className="bm-search"
            value={query}
            placeholder={t('bookmarks.search')}
            aria-label={t('bookmarks.search')}
            onChange={(e) => setQuery(e.target.value)}
          />
          <label className="bm-sort">
            <span className="bm-small muted">{t('bookmarks.sort')}</span>
            <select value={sort} onChange={(e) => setSort(e.target.value as BookmarkSort)}>
              {SORTS.map((s) => (
                <option key={s} value={s}>
                  {t(`bookmarks.sort.${s}`)}
                </option>
              ))}
            </select>
          </label>
        </div>
        {selectedIds.length > 0 && editing == null && (
          <div className="bm-selbar" role="toolbar" aria-label={t('bookmarks.selected', { n: selectedIds.length })}>
            <span>{t('bookmarks.selected', { n: selectedIds.length })}</span>
            {single && (
              <>
                <button type="button" className="bm-button" onClick={() => openAnchor(single.anchor, group, catalog.works)}>
                  {t('bookmarks.open')}
                </button>
                <button type="button" className="bm-button" onClick={() => setEditing(single.id)}>
                  {t('bookmarks.edit')}
                </button>
              </>
            )}
            <select
              value=""
              aria-label={t('bookmarks.moveTo')}
              onChange={(e) => {
                const v = e.target.value;
                if (v) void moveTo(selectedIds, v === 'none' ? null : Number(v));
              }}
            >
              <option value="">{t('bookmarks.moveTo')}</option>
              <option value="none">{t('bookmarks.none')}</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <button type="button" className="bm-button danger" onClick={() => void remove(selectedIds)}>
              {t('bookmarks.delete')}
            </button>
            <button type="button" className="bm-button" onClick={() => setSelected(new Set())}>
              {t('bookmarks.clearSelection')}
            </button>
          </div>
        )}
        {error && <p className="error bm-small bm-error">{error}</p>}
        {all.data && total === 0 && <p className="muted bm-empty">{t('bookmarks.empty', { keys: formatKeys('mod+d') })}</p>}
        {all.data && total > 0 && list.length === 0 && <p className="muted bm-empty">{t('bookmarks.noMatch')}</p>}
        <div className="bm-scroll">
          <MeasuredList
            as="div"
            role="listbox"
            aria-multiselectable
            className="bm-rows"
            scroll="parent"
            count={list.length}
            estimate={64}
            itemKey={(i) => list[i]!.id}
            onRange={onRange}
            handle={listHandle}
            aria-label={t('panel.bookmarks')}
            render={(i) => {
              const b = list[i]!;
              const cat = b.categoryId != null ? catById.get(b.categoryId) : undefined;
              if (editing === b.id) {
                return <BookmarkEditor bookmark={b} title={refOf(b)} categories={categories} onClose={() => setEditing(null)} act={act} />;
              }
              const q = previews[b.id];
              return (
                <div
                  ref={(el) => {
                    if (el) rowEls.current.set(b.id, el);
                    else rowEls.current.delete(b.id);
                  }}
                  className={`bm-row${selected.has(b.id) ? ' selected' : ''}${dropTarget === b.id ? ' drop-before' : ''}`}
                  role="option"
                  aria-selected={selected.has(b.id)}
                  aria-description={keysHint}
                  tabIndex={b.id === tabStop ? 0 : -1}
                  draggable
                  title={t('bookmarks.dragHint')}
                  onClick={(e) => {
                    setActive(b.id);
                    click(e, b, i);
                  }}
                  onDoubleClick={() => openAnchor(b.anchor, group, catalog.works)}
                  onKeyDown={(e) => rowKey(e, b, i)}
                  onDragStart={(e) => startDrag(e, selected.has(b.id) ? selectedIds : [b.id])}
                  onDragEnd={endDrag}
                  {...dropBefore(b.id)}
                >
                  <span className={`bm-dot ${cat ? `c-${cat.color}` : 'none'}`} title={cat?.name ?? t('bookmarks.none')} aria-hidden="true" />
                  <div className="bm-row-main">
                    <div className="bm-row-head">
                      <span className="bm-ref">{refOf(b)}</span>
                      {b.label.trim() && <span className="bm-label">{b.label}</span>}
                      <span className="bm-flex" />
                      <span className="bm-date">{dateText(b.createdAt)}</span>
                    </div>
                    {q && <span className="bm-preview">{q.parts.map((p) => p.text).join(' ').slice(0, 200)}</span>}
                    {b.note.trim() && <span className="bm-note">{b.note}</span>}
                  </div>
                </div>
              );
            }}
          />
          {dragging && sort === 'manual' && (
            <div className={`bm-drop-end${dropTarget === -1 ? ' over' : ''}`} {...dropBefore(null)}>
              {t('bookmarks.dropEnd')}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

/** Inline editor of one bookmark: label (rename), category, note. */
function BookmarkEditor({
  bookmark,
  title,
  categories,
  onClose,
  act,
}: {
  bookmark: BookmarkEntry;
  title: string;
  categories: BookmarkCategory[];
  onClose: () => void;
  act: (fn: () => Promise<unknown>) => Promise<void>;
}) {
  const t = useT();
  const [label, setLabel] = useState(bookmark.label);
  const [note, setNote] = useState(bookmark.note);
  const [category, setCategory] = useState<number | null>(bookmark.categoryId);
  const save = () =>
    act(async () => {
      if (label !== bookmark.label || note !== bookmark.note || category !== bookmark.categoryId) {
        await bookmarksApi.update(bookmark.id, label, note, category);
      }
      onClose();
    });
  return (
    <form
      className="bm-row bm-editor"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
      }}
    >
      <div className="bm-row-main">
        <span className="bm-ref">{title}</span>
        <div className="bm-editor-fields">
          <input autoFocus value={label} maxLength={200} placeholder={t('bookmarks.label')} aria-label={t('bookmarks.label')} onChange={(e) => setLabel(e.target.value)} />
          <select value={category ?? ''} aria-label={t('bookmarks.categories')} onChange={(e) => setCategory(e.target.value ? Number(e.target.value) : null)}>
            <option value="">{t('bookmarks.none')}</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <textarea value={note} rows={2} maxLength={10_000} placeholder={t('bookmarks.note')} aria-label={t('bookmarks.note')} onChange={(e) => setNote(e.target.value)} />
        <div className="bm-editor-actions">
          <button type="button" className="bm-button" onClick={onClose}>
            {t('bookmarks.cancel')}
          </button>
          <button type="submit" className="bm-button primary">
            {t('bookmarks.done')}
          </button>
        </div>
      </div>
    </form>
  );
}
