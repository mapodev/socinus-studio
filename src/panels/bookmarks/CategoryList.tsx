/**
 * Category column of the bookmarks panel: "All", "No category" and the user's categories with
 * colour dot and count. Bookmarks dropped on a category move there; categories reorder by drag or
 * Alt+↑/↓ on the name; rename (double-click), colour and delete inline.
 */
import { useState } from 'react';
import { Check, Pencil, Plus, Trash2, X } from 'lucide-react';
import { MARK_COLORS, type MarkColor } from '../../ipc/api';
import { bookmarksApi, MAX_CATEGORY_NAME, type BookmarkCategory } from '../../ipc/bookmarks';
import { useT } from '../../app/i18n';
import { moveBy, type CategorySel } from './model';

/** What is being dragged inside the panel (WebKit hides drag data during dragover). */
export const drag: { current: { kind: 'bookmarks'; ids: number[] } | { kind: 'category'; id: number } | null } = { current: null };

interface Props {
  categories: BookmarkCategory[];
  total: number;
  uncategorized: number;
  sel: CategorySel;
  onSelect: (sel: CategorySel) => void;
  onDropBookmarks: (ids: number[], categoryId: number | null) => void;
  act: (fn: () => Promise<unknown>) => Promise<void>;
}

const same = (a: CategorySel, b: CategorySel) => a.kind === b.kind && (a.kind !== 'category' || (b.kind === 'category' && a.id === b.id));

export function CategoryList({ categories, total, uncategorized, sel, onSelect, onDropBookmarks, act }: Props) {
  const t = useT();
  const [name, setName] = useState('');
  const [over, setOver] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<number | null>(null);
  const [newName, setNewName] = useState('');
  const [palette, setPalette] = useState<number | null>(null);
  const [confirm, setConfirm] = useState<number | null>(null);

  const create = () =>
    act(async () => {
      const n = name.trim();
      if (!n) return;
      const c = await bookmarksApi.createCategory(n, MARK_COLORS[categories.length % MARK_COLORS.length]!);
      setName('');
      onSelect({ kind: 'category', id: c.id });
    });

  /** Alt+↑/↓ on a category name moves it one place (keeps the focus on it). */
  const moveKey = (e: React.KeyboardEvent<HTMLButtonElement>, id: number) => {
    const dir = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
    if (!dir || !e.altKey) return;
    e.preventDefault();
    const order = categories.map((c) => c.id);
    const next = moveBy(order, [id], dir);
    if (next.every((x, i) => x === order[i])) return;
    const button = e.currentTarget;
    void act(() => bookmarksApi.reorderCategories(next)).then(() => requestAnimationFrame(() => button.focus()));
  };

  const dropOn = (key: string, categoryId: number | null) => ({
    onDragOver: (e: React.DragEvent) => {
      const d = drag.current;
      if (!d || (d.kind === 'category' && categoryId == null)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      setOver(key);
    },
    onDragLeave: () => setOver((o) => (o === key ? null : o)),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      setOver(null);
      const d = drag.current;
      drag.current = null;
      if (!d) return;
      if (d.kind === 'bookmarks') onDropBookmarks(d.ids, categoryId);
      else if (categoryId != null && d.id !== categoryId) {
        const ids = categories.map((c) => c.id).filter((id) => id !== d.id);
        ids.splice(ids.indexOf(categoryId), 0, d.id);
        void act(() => bookmarksApi.reorderCategories(ids));
      }
    },
  });

  // "No category" accepts dropped bookmarks (they lose their category).
  const fixed = (key: 'all' | 'none', label: string, count: number, s: CategorySel) => (
    <li key={key} {...(key === 'none' ? dropOn(key, null) : {})} className={over === key ? 'bm-drop' : undefined}>
      <button type="button" className={`bm-cat${same(sel, s) ? ' active' : ''}`} onClick={() => onSelect(s)} aria-pressed={same(sel, s)}>
        <span className={`bm-dot ${key}`} aria-hidden="true" />
        <span className="bm-cat-name">{label}</span>
        <span className="bm-count">{count}</span>
      </button>
    </li>
  );

  return (
    <aside className="bm-side" aria-label={t('bookmarks.categories')}>
      <ul className="bm-cats">
        {fixed('all', t('bookmarks.all'), total, { kind: 'all' })}
        {fixed('none', t('bookmarks.none'), uncategorized, { kind: 'none' })}
      </ul>
      <h3 className="bm-side-title">{t('bookmarks.categories')}</h3>
      <ul className="bm-cats">
        {categories.map((c) => {
          const key = `c${c.id}`;
          const s: CategorySel = { kind: 'category', id: c.id };
          return (
            <li
              key={c.id}
              className={over === key ? 'bm-drop' : undefined}
              draggable={renaming !== c.id}
              onDragStart={(e) => {
                e.dataTransfer.setData('text/plain', '');
                e.dataTransfer.effectAllowed = 'move';
                drag.current = { kind: 'category', id: c.id };
              }}
              onDragEnd={() => (drag.current = null)}
              {...dropOn(key, c.id)}
            >
              {renaming === c.id ? (
                <form
                  className="bm-cat-rename"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void act(async () => {
                      if (newName.trim() && newName.trim() !== c.name) await bookmarksApi.renameCategory(c.id, newName);
                      setRenaming(null);
                    });
                  }}
                >
                  <input autoFocus value={newName} maxLength={MAX_CATEGORY_NAME} aria-label={t('bookmarks.categoryName')} onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setRenaming(null)} />
                  <button type="submit" className="bm-icon" aria-label={t('bookmarks.done')} title={t('bookmarks.done')}>
                    <Check size={14} />
                  </button>
                  <button type="button" className="bm-icon" aria-label={t('bookmarks.cancel')} title={t('bookmarks.cancel')} onClick={() => setRenaming(null)}>
                    <X size={14} />
                  </button>
                </form>
              ) : (
                <div className={`bm-cat${same(sel, s) ? ' active' : ''}`}>
                  <button
                    type="button"
                    className={`bm-dot c-${c.color}`}
                    title={`${t('bookmarks.color')}: ${t(`bookmarks.color.${c.color}`)}`}
                    aria-label={`${t('bookmarks.color')}: ${t(`bookmarks.color.${c.color}`)}`}
                    aria-expanded={palette === c.id}
                    onClick={() => setPalette((p) => (p === c.id ? null : c.id))}
                  />
                  <button
                    type="button"
                    className="bm-cat-name"
                    aria-pressed={same(sel, s)}
                    aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                    onClick={() => onSelect(s)}
                    onKeyDown={(e) => moveKey(e, c.id)}
                    onDoubleClick={() => {
                      setNewName(c.name);
                      setRenaming(c.id);
                    }}
                  >
                    {c.name}
                  </button>
                  <span className="bm-count">{c.count}</span>
                  <span className="bm-cat-actions">
                    <button
                      type="button"
                      className="bm-icon"
                      title={t('bookmarks.renameCategory')}
                      aria-label={t('bookmarks.renameCategory')}
                      onClick={() => {
                        setNewName(c.name);
                        setRenaming(c.id);
                      }}
                    >
                      <Pencil size={13} />
                    </button>
                    {confirm === c.id ? (
                      <button
                        type="button"
                        className="bm-danger"
                        title={t('bookmarks.deleteCategoryHint')}
                        onBlur={() => setConfirm(null)}
                        onClick={() =>
                          void act(async () => {
                            await bookmarksApi.deleteCategory(c.id);
                            setConfirm(null);
                            if (same(sel, s)) onSelect({ kind: 'all' });
                          })
                        }
                      >
                        {t('bookmarks.delete')}
                      </button>
                    ) : (
                      <button type="button" className="bm-icon" title={t('bookmarks.deleteCategory')} aria-label={t('bookmarks.deleteCategory')} onClick={() => setConfirm(c.id)}>
                        <Trash2 size={13} />
                      </button>
                    )}
                  </span>
                </div>
              )}
              {palette === c.id && (
                <div className="bm-palette" role="radiogroup" aria-label={t('bookmarks.color')}>
                  {MARK_COLORS.map((color: MarkColor) => (
                    <button
                      key={color}
                      type="button"
                      role="radio"
                      aria-checked={color === c.color}
                      className={`bm-dot c-${color}`}
                      title={t(`bookmarks.color.${color}`)}
                      aria-label={t(`bookmarks.color.${color}`)}
                      onClick={() =>
                        void act(async () => {
                          setPalette(null);
                          if (color !== c.color) await bookmarksApi.recolorCategory(c.id, color);
                        })
                      }
                    />
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <form
        className="bm-create"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <input value={name} maxLength={MAX_CATEGORY_NAME} placeholder={t('bookmarks.newCategory')} aria-label={t('bookmarks.categoryName')} onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="bm-icon" title={t('bookmarks.create')} aria-label={t('bookmarks.create')} disabled={!name.trim()}>
          <Plus size={15} />
        </button>
      </form>
    </aside>
  );
}
