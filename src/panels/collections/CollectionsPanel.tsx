/**
 * Collections panel: named lists of passages (verse lists, work passages) and smart lists (B5).
 * Passages are added from the link group's current passage or typed in; section headings group
 * them; entries and headings are ordered by drag and drop, the arrow buttons or Alt+↑/↓ (Alt+Home /
 * Alt+End) on a focused row; every entry has a remark and a note. Clicking an entry moves the link
 * group there. Previews resolve through `userApi.resolveQuotes` (protected text only for display,
 * never stored). Outputs: copy as text, sermon, Bible study, book (PDF) in `OutputBar`, slides in
 * the Present menu. Smart lists live in `SmartViews.tsx`.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { ArrowDown, ArrowUp, Check, Heading, Pencil, Plus, Sparkles, StickyNote, Trash2, X } from 'lucide-react';
import { listsApi, userApi, type Collection, type CollectionItem, type ListHeading } from '../../ipc/api';
import { parseQuery } from '../../core/bibleref';
import { useLinks, useSettings } from '../../app/store';
import { useT } from '../../app/i18n';
import './texts';
import { anchorLabel, anchorPassage, errorText, passageAnchor, useUserData } from '../../app/userData';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import './collections.css';
import { MeasuredList } from '../../app/virtual/MeasuredList';
import { trackSave } from '../../app/autosave';
import { useQuotePreviews } from '../../app/quotePreviews';
import { openPresentMenu, PresentButton } from '../slides/PresentMenu';
import { FIND_ROOT } from '../../app/find/registry';
import { refAttrs } from '../../app/RefHoverCard';
import { buildRows, keyMove, moveRows } from './model';
import { OutputBar } from './OutputBar';
import { SmartForm, SmartView } from './SmartViews';


function move<T>(list: T[], from: number, to: number): T[] {
  const out = [...list];
  const [x] = out.splice(from, 1);
  if (x !== undefined) out.splice(to, 0, x);
  return out;
}

/** What the main area shows. */
type View = { kind: 'list'; id: number } | { kind: 'smart'; id: number } | { kind: 'newSmart' } | null;

function initialView(params: PanelProps['params']): View {
  if (typeof params.smartId === 'number') return { kind: 'smart', id: params.smartId };
  if (typeof params.collectionId === 'number') return { kind: 'list', id: params.collectionId };
  return null;
}

export function CollectionsPanel(props: PanelProps) {
  const t = useT();
  const [group] = usePanelGroup(props);
  const [view, setView] = useState<View>(() => initialView(props.params));
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState<number | null>(null);
  const collections = useUserData(() => userApi.listCollections(), ['collections'], []);
  const smart = useUserData(() => listsApi.smartLists(), ['collections'], []);
  const selected = view?.kind === 'list' ? view.id : null;
  const smartId = view?.kind === 'smart' ? view.id : null;

  useEffect(() => {
    if ((props.params.collectionId ?? null) !== selected || (props.params.smartId ?? null) !== smartId)
      props.api.updateParameters({ ...props.params, collectionId: selected, smartId });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- write the selection back only when it changes; `props` are this render's
  }, [selected, smartId]);

  const act = async (fn: () => Promise<unknown>) => {
    try {
      setError(null);
      await fn();
    } catch (e) {
      setError(errorText(e, t));
    }
  };

  const create = () =>
    act(async () => {
      if (!name.trim()) return;
      const c = await userApi.createCollection(name.trim());
      setName('');
      setView({ kind: 'list', id: c.id });
    });

  const list = collections.data ?? [];
  const smartLists = smart.data ?? [];
  const reorder = (from: number, to: number) => act(() => userApi.reorderCollections(move(list, from, to).map((c) => c.id)));
  const current = list.find((c) => c.id === selected) ?? null;
  const currentSmart = smartLists.find((s) => s.id === smartId) ?? null;

  return (
    <div className="panel collections-panel">
      <PanelHeader props={props}>
        <span className="panel-title">{t('panel.collections')}</span>
        <PresentButton context={current ? { kind: 'collection', id: current.id, title: current.name } : null} disabled={!current || current.itemCount === 0} />
      </PanelHeader>
      <div className="collections-layout">
        <aside className="collections-side">
          <form
            className="collections-create"
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <input value={name} placeholder={t('collections.new')} aria-label={t('collections.name')} onChange={(e) => setName(e.target.value)} />
            <button type="submit" className="col-icon" title={t('collections.create')} aria-label={t('collections.create')} disabled={!name.trim()}>
              <Plus size={16} />
            </button>
          </form>
          {list.length === 0 && collections.data && <p className="muted col-small">{t('collections.empty')}</p>}
          <ul className="collections-list">
            {list.map((c, i) => (
              <li
                key={c.id}
                draggable
                onDragStart={() => setDragging(i)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  if (dragging !== null && dragging !== i) void reorder(dragging, i);
                  setDragging(null);
                }}
              >
                <button
                  type="button"
                  className={`collections-item${c.id === selected ? ' active' : ''}`}
                  onClick={() => setView({ kind: 'list', id: c.id })}
                  onContextMenu={(e) => openPresentMenu(e, { kind: 'collection', id: c.id, title: c.name })}
                >
                  <span className="collections-item-name">{c.name}</span>
                  <span className="muted col-small">{t('collections.count', { n: c.itemCount })}</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="collections-smart-head">
            <span>{t('collections.smart.title')}</span>
            <button type="button" className="col-icon" title={t('collections.smart.new')} aria-label={t('collections.smart.new')} onClick={() => setView({ kind: 'newSmart' })}>
              <Plus size={15} />
            </button>
          </div>
          {smartLists.length === 0 && smart.data && <p className="muted col-small">{t('collections.smart.empty')}</p>}
          <ul className="collections-list">
            {smartLists.map((s) => (
              <li key={s.id}>
                <button type="button" className={`collections-item collections-smart-item${s.id === smartId ? ' active' : ''}`} onClick={() => setView({ kind: 'smart', id: s.id })}>
                  <span className="collections-item-name">
                    <Sparkles size={12} aria-hidden /> {s.name}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {error && <p className="error col-small">{error}</p>}
        </aside>
        <section className="collections-main" {...FIND_ROOT}>
          {view?.kind === 'newSmart' ? (
            <SmartForm
              smart={null}
              onSaved={(s) => {
                smart.reload();
                setView({ kind: 'smart', id: s.id });
              }}
              onCancel={() => setView(null)}
            />
          ) : currentSmart ? (
            <SmartView key={currentSmart.id} smart={currentSmart} group={group} onGone={(listId) => {
                smart.reload();
                collections.reload();
                setView(listId ? { kind: 'list', id: listId } : null);
              }}
            />
          ) : current ? (
            <CollectionView key={current.id} collection={current} group={group} onDeleted={() => setView(null)} />
          ) : (
            <p className="muted collections-placeholder">{t('collections.select')}</p>
          )}
        </section>
      </div>
    </div>
  );
}

function CollectionView({ collection, group, onDeleted }: { collection: Collection; group: PanelProps['params']['group']; onDeleted: () => void }) {
  const t = useT();
  const uiLang = useSettings((s) => s.uiLang);
  const defaultVersion = useSettings((s) => s.defaultVersion);
  const passage = useLinks((s) => s.passage[group ?? 'A']);
  const setPassage = useLinks((s) => s.setPassage);
  const [ref, setRef] = useState('');
  const [heading, setHeading] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [newName, setNewName] = useState(collection.name);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [dragging, setDragging] = useState<number | null>(null);
  const [output, setOutput] = useState(false);
  const items = useUserData(() => userApi.collectionItems(collection.id), ['collections'], [collection.id]);
  const headings = useUserData(() => listsApi.headings(collection.id).catch(() => [] as ListHeading[]), ['collections'], [collection.id]);
  const order = useUserData(() => listsApi.entries(collection.id).catch(() => null), ['collections'], [collection.id]);
  const list = useMemo(() => items.data ?? [], [items.data]);
  const rows = useMemo(() => buildRows(list, headings.data ?? [], order.data ?? null), [list, headings.data, order.data]);
  const box = useRef<HTMLDivElement>(null);
  const [focusKey, setFocusKey] = useState<string | null>(null);

  const act = async (fn: () => Promise<unknown>) => {
    try {
      setError(null);
      await fn();
    } catch (e) {
      setError(errorText(e, t));
    }
  };

  // Previews for the rendered entries only (the list is virtualised): visible rows → item indices.
  const [range, setRange] = useState<[number, number]>([0, 0]);
  const onRange = useCallback((first: number, last: number) => setRange((r) => (r[0] === first && r[1] === last ? r : [first, last])), []);
  const itemRange = useMemo((): [number, number] => {
    const visible = rows.slice(range[0], range[1] + 1).flatMap((r) => (r.kind === 'item' ? [list.indexOf(r.item)] : []));
    return visible.length ? [Math.min(...visible), Math.max(...visible)] : [0, 0];
  }, [rows, range, list]);
  const previews = useQuotePreviews(list, itemRange, defaultVersion, { onError: (e) => setError(errorText(e, t)) });

  const addCurrent = () => act(() => userApi.addCollectionItem(collection.id, passageAnchor(passage)));
  const addTyped = () =>
    act(async () => {
      const parsed = parseQuery(ref, uiLang);
      if (!parsed) {
        setError(t('collections.invalid'));
        return;
      }
      await userApi.addCollectionItem(collection.id, { type: 'bible', version: null, canonFrom: parsed.canonFrom, canonTo: parsed.canonTo });
      setRef('');
    });
  const addHeading = () =>
    act(async () => {
      if (!heading.trim()) return;
      await listsApi.addHeading(collection.id, heading.trim());
      setHeading('');
    });
  const reorder = (from: number, to: number) => {
    const key = rows[from]?.key ?? null;
    return act(async () => {
      await listsApi.reorderEntries(collection.id, moveRows(rows, from, to));
      setFocusKey(key);
    });
  };

  // Keep the keyboard focus on a moved row once the list has redrawn.
  useEffect(() => {
    if (!focusKey) return;
    const el = box.current?.querySelector<HTMLElement>(`[data-key="${focusKey}"]`);
    if (el && document.activeElement !== el && box.current?.contains(document.activeElement)) el.focus();
  }, [rows, focusKey]);

  const onRowKey = (e: KeyboardEvent<HTMLDivElement>, i: number) => {
    if (!e.altKey || e.target !== e.currentTarget) return;
    const to = keyMove(e.key, i, rows.length);
    if (to === null) return;
    e.preventDefault();
    void reorder(i, to);
  };

  const open = (item: CollectionItem) => {
    if (item.anchor.type === 'bible') setPassage(group ?? 'A', anchorPassage(item.anchor));
  };

  const dragProps = (i: number) => ({
    draggable: true,
    onDragStart: () => setDragging(i),
    onDragEnd: () => setDragging(null),
    onDragOver: (e: DragEvent) => e.preventDefault(),
    onDrop: () => {
      if (dragging !== null && dragging !== i) void reorder(dragging, i);
      setDragging(null);
    },
  });

  const moveButtons = (i: number) => (
    <>
      <button type="button" className="col-icon" title={t('collections.up')} aria-label={t('collections.up')} disabled={i === 0} onClick={() => void reorder(i, i - 1)}>
        <ArrowUp size={14} />
      </button>
      <button type="button" className="col-icon" title={t('collections.down')} aria-label={t('collections.down')} disabled={i === rows.length - 1} onClick={() => void reorder(i, i + 1)}>
        <ArrowDown size={14} />
      </button>
    </>
  );

  const numbers = useMemo(() => {
    let n = 0;
    return rows.map((r) => (r.kind === 'item' ? ++n : 0));
  }, [rows]);

  return (
    <div className="collection-view" ref={box}>
      <div className="collection-head">
        {renaming ? (
          <form
            className="collection-rename"
            onSubmit={(e) => {
              e.preventDefault();
              void act(async () => {
                await userApi.updateCollection(collection.id, newName, collection.description);
                setRenaming(false);
              });
            }}
          >
            <input autoFocus value={newName} aria-label={t('collections.name')} onChange={(e) => setNewName(e.target.value)} />
            <button type="submit" className="col-icon" title={t('collections.rename')} aria-label={t('collections.rename')} disabled={!newName.trim()}>
              <Check size={16} />
            </button>
            <button type="button" className="col-icon" aria-label={t('collections.cancel')} onClick={() => setRenaming(false)}>
              <X size={16} />
            </button>
          </form>
        ) : (
          <h2 className="collection-title">{collection.name}</h2>
        )}
        <button type="button" className={`col-button collection-output-toggle${output ? ' active' : ''}`} aria-expanded={output} onClick={() => setOutput((o) => !o)} disabled={list.length === 0}>
          {t('collections.output')}
        </button>
        <button type="button" className="col-icon" title={t('collections.rename')} aria-label={t('collections.rename')} onClick={() => setRenaming(true)}>
          <Pencil size={15} />
        </button>
        {confirmDelete ? (
          <button
            type="button"
            className="col-danger"
            onBlur={() => setConfirmDelete(false)}
            onClick={() =>
              void act(async () => {
                await userApi.deleteCollection(collection.id);
                onDeleted();
              })
            }
          >
            {t('collections.deleteConfirm')}
          </button>
        ) : (
          <button type="button" className="col-icon" title={t('collections.delete')} aria-label={t('collections.delete')} onClick={() => setConfirmDelete(true)}>
            <Trash2 size={15} />
          </button>
        )}
      </div>
      {output && list.length > 0 && <OutputBar title={collection.name} rows={rows} />}
      <div className="collection-add">
        <button type="button" className="col-button" onClick={() => void addCurrent()}>
          <Plus size={15} /> {t('collections.addCurrent')}
        </button>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void addTyped();
          }}
        >
          <input value={ref} placeholder={t('collections.addRef')} aria-label={t('collections.addRef')} onChange={(e) => setRef(e.target.value)} />
          <button type="submit" className="col-button" disabled={!ref.trim()}>
            {t('collections.add')}
          </button>
        </form>
        <form
          className="collection-heading-add"
          onSubmit={(e) => {
            e.preventDefault();
            void addHeading();
          }}
        >
          <input value={heading} placeholder={t('collections.headingNew')} aria-label={t('collections.headingNew')} maxLength={200} onChange={(e) => setHeading(e.target.value)} />
          <button type="submit" className="col-button" disabled={!heading.trim()}>
            <Heading size={14} /> {t('collections.headingAdd')}
          </button>
        </form>
      </div>
      {error && <p className="error col-small collection-error">{error}</p>}
      {items.data && list.length === 0 && <p className="muted collection-empty">{t('collections.noItems')}</p>}
      {rows.length > 1 && <p className="muted col-small collection-hint">{t('collections.moveHint')}</p>}
      <MeasuredList
        as="ol"
        className="collection-items"
        scroll="parent"
        count={rows.length}
        estimate={96}
        itemKey={(i) => rows[i]!.key}
        onRange={onRange}
        findText={(i) => {
          const item = list[i]!;
          const q = previews[item.id];
          return `${anchorLabel(item.anchor, uiLang)} ${q && !q.error ? q.parts.map((p) => p.text).join(' ').slice(0, 240) : ''}`;
        }}
        render={(i) => {
          const row = rows[i]!;
          if (row.kind === 'heading')
            return (
              <div className={`collection-heading${dragging === i ? ' dragging' : ''}`} data-key={row.key} tabIndex={0} aria-label={row.heading.title} onKeyDown={(e) => onRowKey(e, i)} {...dragProps(i)}>
                <HeadingTitle heading={row.heading} />
                <div className="entry-actions">
                  {moveButtons(i)}
                  <button
                    type="button"
                    className="col-icon"
                    title={t('collections.headingDelete')}
                    aria-label={t('collections.headingDelete')}
                    onClick={() => void act(() => listsApi.deleteHeading(row.heading.id))}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            );
          const item = row.item;
          const q = previews[item.id];
          return (
            <div
              className={`collection-entry${dragging === i ? ' dragging' : ''}`}
              data-n={numbers[i]}
              data-key={row.key}
              tabIndex={0}
              aria-label={anchorLabel(item.anchor, uiLang)}
              onKeyDown={(e) => onRowKey(e, i)}
              {...dragProps(i)}
            >
              <div className="entry-main">
                <button type="button" className="entry-ref" onClick={() => open(item)} {...(item.anchor.type === 'bible' ? refAttrs(item.anchor.canonFrom, item.anchor.canonTo) : {})}>
                  {anchorLabel(item.anchor, uiLang)}
                </button>
                {q && !q.error && (
                  <span className={`entry-text${q.protected ? ' protected' : ''}`}>
                    {q.parts
                      .map((p) => p.text)
                      .join(' ')
                      .slice(0, 240)}
                  </span>
                )}
                {q?.error && <span className="error col-small">{q.error}</span>}
                <LabelInput item={item} />
                <NoteInput item={item} />
              </div>
              <div className="entry-actions">
                {moveButtons(i)}
                <button type="button" className="col-icon" title={t('collections.remove')} aria-label={t('collections.remove')} onClick={() => void act(() => userApi.removeCollectionItem(item.id))}>
                  <Trash2 size={14} />
                </button>
              </div>
            </div>
          );
        }}
      />
    </div>
  );
}

/** A section heading, renamed in place (the pencil button). */
function HeadingTitle({ heading }: { heading: ListHeading }) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(heading.title);
  useEffect(() => setValue(heading.title), [heading.title]);
  const save = () => {
    setEditing(false);
    if (value.trim() && value.trim() !== heading.title) void trackSave(listsApi.renameHeading(heading.id, value.trim())).catch(() => setValue(heading.title));
    else setValue(heading.title);
  };
  if (editing)
    return (
      <form
        className="heading-rename"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <input autoFocus value={value} maxLength={200} aria-label={t('collections.headingRename')} onChange={(e) => setValue(e.target.value)} onBlur={save} />
      </form>
    );
  return (
    <h3 className="collection-heading-title">
      <span>{heading.title}</span>
      <button type="button" className="col-icon" title={t('collections.headingRename')} aria-label={t('collections.headingRename')} onClick={() => setEditing(true)}>
        <Pencil size={13} />
      </button>
    </h3>
  );
}

/**
 * A field of an entry saved when leaving it; the list is virtualised, so a row scrolled out of
 * view unmounts without a blur and saves then.
 */
function useSavedField(id: number, stored: string, save: (value: string) => Promise<unknown>) {
  const [value, setValue] = useState(stored);
  useEffect(() => setValue(stored), [stored]);
  const pending = useRef({ value, stored, save });
  pending.current = { value, stored, save };
  useEffect(
    () => () => {
      const p = pending.current;
      if (p.value !== p.stored) trackSave(p.save(p.value)).catch(() => undefined);
    },
    [id],
  );
  const flush = () => {
    if (value !== stored) void trackSave(save(value)).catch(() => undefined);
  };
  return { value, setValue, flush };
}

/** Remark of an entry (short, synced with the app), saved when leaving the field. */
function LabelInput({ item }: { item: CollectionItem }) {
  const t = useT();
  const f = useSavedField(item.id, item.label, (v) => userApi.updateCollectionItem(item.id, v));
  return <input className="entry-label" value={f.value} placeholder={t('collections.label')} aria-label={t('collections.label')} onChange={(e) => f.setValue(e.target.value)} onBlur={f.flush} />;
}

/** Note of an entry (multi-line, local), shown when it has text or after "Add note". */
function NoteInput({ item }: { item: CollectionItem }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const f = useSavedField(item.id, item.note ?? '', (v) => listsApi.setNote(item.id, v));
  if (!open && !f.value)
    return (
      <button type="button" className="entry-note-add" onClick={() => setOpen(true)}>
        <StickyNote size={12} aria-hidden /> {t('collections.noteAdd')}
      </button>
    );
  return (
    <textarea
      className="entry-note"
      value={f.value}
      autoFocus={open && !f.value}
      rows={Math.min(6, Math.max(2, f.value.split('\n').length))}
      maxLength={4000}
      placeholder={t('collections.noteHint')}
      aria-label={t('collections.note')}
      onChange={(e) => f.setValue(e.target.value)}
      onBlur={() => {
        f.flush();
        if (!f.value) setOpen(false);
      }}
    />
  );
}
