/**
 * Collections panel: named lists of passages (verse lists, work passages). Passages are added from
 * the link group's current passage or typed in; order by drag and drop or the arrow buttons;
 * clicking an entry moves the link group there. Previews resolve through `userApi.resolveQuotes`
 * (protected text only for display, never stored).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Check, Pencil, Plus, Trash2, X } from 'lucide-react';
import { userApi, type Collection, type CollectionItem, type ResolvedQuote } from '../../ipc/api';
import { parseQuery } from '../../core/bibleref';
import { useLinks, useSettings } from '../../app/store';
import { addTexts, useT } from '../../app/i18n';
import { anchorLabel, anchorPassage, errorText, passageAnchor, useUserData } from '../../app/userData';
import { PanelHeader, usePanelGroup } from '../PanelHeader';
import type { PanelProps } from '../registry';
import './collections.css';
import { MeasuredList } from '../../app/virtual/MeasuredList';
import { openPresentMenu, PresentButton } from '../slides/PresentMenu';
import { AddToBookButton, blocksForAnchors } from '../bookbuilder/AddToBook';

/** Anchors per `resolveQuotes` call (the command accepts at most 50). */
const RESOLVE_BATCH = 50;

addTexts({
  de: {
    'panel.collections': 'Verslisten',
    'collections.new': 'Neue Versliste',
    'collections.name': 'Name der Versliste',
    'collections.create': 'Anlegen',
    'collections.empty': 'Noch keine Verslisten.',
    'collections.select': 'Eine Versliste wählen oder anlegen.',
    'collections.addCurrent': 'Aktuelle Stelle hinzufügen',
    'collections.addRef': 'Stelle eingeben, z. B. Joh 1,1-3',
    'collections.add': 'Hinzufügen',
    'collections.invalid': 'Stelle nicht erkannt',
    'collections.noItems': 'Noch keine Stellen in dieser Versliste.',
    'collections.label': 'Bemerkung',
    'collections.up': 'Nach oben',
    'collections.down': 'Nach unten',
    'collections.remove': 'Entfernen',
    'collections.rename': 'Umbenennen',
    'collections.delete': 'Versliste löschen',
    'collections.deleteConfirm': 'Wirklich löschen?',
    'collections.count': '{n} Stellen',
    'collections.description': 'Beschreibung',
    'collections.cancel': 'Abbrechen',
  },
  en: {
    'panel.collections': 'Verse lists',
    'collections.new': 'New verse list',
    'collections.name': 'Verse list name',
    'collections.create': 'Create',
    'collections.empty': 'No verse lists yet.',
    'collections.select': 'Choose or create a verse list.',
    'collections.addCurrent': 'Add current passage',
    'collections.addRef': 'Enter a passage, e.g. John 1:1-3',
    'collections.add': 'Add',
    'collections.invalid': 'Passage not recognized',
    'collections.noItems': 'No passages in this verse list yet.',
    'collections.label': 'Remark',
    'collections.up': 'Move up',
    'collections.down': 'Move down',
    'collections.remove': 'Remove',
    'collections.rename': 'Rename',
    'collections.delete': 'Delete verse list',
    'collections.deleteConfirm': 'Really delete?',
    'collections.count': '{n} passages',
    'collections.description': 'Description',
    'collections.cancel': 'Cancel',
  },
  pl: {
    'panel.collections': 'Listy wersetów',
    'collections.new': 'Nowa lista wersetów',
    'collections.name': 'Nazwa listy wersetów',
    'collections.create': 'Utwórz',
    'collections.empty': 'Brak list wersetów.',
    'collections.select': 'Wybierz lub utwórz listę wersetów.',
    'collections.addCurrent': 'Dodaj bieżący fragment',
    'collections.addRef': 'Wpisz fragment, np. J 1,1-3',
    'collections.add': 'Dodaj',
    'collections.invalid': 'Nie rozpoznano fragmentu',
    'collections.noItems': 'Ta lista wersetów nie ma jeszcze fragmentów.',
    'collections.label': 'Uwaga',
    'collections.up': 'W górę',
    'collections.down': 'W dół',
    'collections.remove': 'Usuń',
    'collections.rename': 'Zmień nazwę',
    'collections.delete': 'Usuń listę wersetów',
    'collections.deleteConfirm': 'Na pewno usunąć?',
    'collections.count': 'Fragmenty: {n}',
    'collections.description': 'Opis',
    'collections.cancel': 'Anuluj',
  },
});

function move<T>(list: T[], from: number, to: number): T[] {
  const out = [...list];
  const [x] = out.splice(from, 1);
  if (x !== undefined) out.splice(to, 0, x);
  return out;
}

export function CollectionsPanel(props: PanelProps) {
  const t = useT();
  const [group] = usePanelGroup(props);
  const [selected, setSelected] = useState<number | null>((props.params.collectionId as number | undefined) ?? null);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState<number | null>(null);
  const collections = useUserData(() => userApi.listCollections(), ['collections'], []);

  useEffect(() => {
    if ((props.params.collectionId ?? null) !== selected) props.api.updateParameters({ ...props.params, collectionId: selected });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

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
      setSelected(c.id);
    });

  const list = collections.data ?? [];
  const reorder = (from: number, to: number) =>
    act(() => userApi.reorderCollections(move(list, from, to).map((c) => c.id)));
  const current = list.find((c) => c.id === selected) ?? null;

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
                  onClick={() => setSelected(c.id)}
                  onContextMenu={(e) => openPresentMenu(e, { kind: 'collection', id: c.id, title: c.name })}
                >
                  <span className="collections-item-name">{c.name}</span>
                  <span className="muted col-small">{t('collections.count', { n: c.itemCount })}</span>
                </button>
              </li>
            ))}
          </ul>
          {error && <p className="error col-small">{error}</p>}
        </aside>
        <section className="collections-main">
          {current ? (
            <CollectionView key={current.id} collection={current} group={group} onDeleted={() => setSelected(null)} />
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
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [newName, setNewName] = useState(collection.name);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [dragging, setDragging] = useState<number | null>(null);
  const [previews, setPreviews] = useState<Record<number, ResolvedQuote>>({});
  const items = useUserData(() => userApi.collectionItems(collection.id), ['collections'], [collection.id]);
  const list = items.data ?? [];

  const act = async (fn: () => Promise<unknown>) => {
    try {
      setError(null);
      await fn();
    } catch (e) {
      setError(errorText(e, t));
    }
  };

  // Previews for the rendered entries only (the list is virtualised), at most 50 per call.
  const [range, setRange] = useState<[number, number]>([0, 0]);
  const onRange = useCallback((first: number, last: number) => setRange((r) => (r[0] === first && r[1] === last ? r : [first, last])), []);
  const itemKey = list.map((i) => i.id).join(',');
  /** Item ids already asked for (also failed ones: never ask twice for the same list). */
  const requested = useRef(new Set<number>());
  useEffect(() => {
    requested.current = new Set();
    setPreviews({});
  }, [itemKey, defaultVersion]);
  useEffect(() => {
    const batch = list.slice(range[0], range[1]).filter((i) => !requested.current.has(i.id)).slice(0, RESOLVE_BATCH);
    if (batch.length === 0) return;
    let alive = true;
    const id = window.setTimeout(() => {
      for (const i of batch) requested.current.add(i.id);
      userApi
        .resolveQuotes(batch.map((i) => i.anchor), defaultVersion)
        .then((qs) => {
          if (!alive) return;
          setPreviews((prev) => {
            const next = { ...prev };
            batch.forEach((item, idx) => {
              const q = qs[idx];
              if (q) next[item.id] = q;
            });
            return next;
          });
        })
        .catch((e: unknown) => alive && setError(errorText(e, t)));
    }, 60);
    return () => {
      alive = false;
      window.clearTimeout(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemKey, defaultVersion, range]);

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
  const reorder = (from: number, to: number) => act(() => userApi.reorderCollectionItems(collection.id, move(list, from, to).map((i) => i.id)));

  const open = (item: CollectionItem) => {
    if (item.anchor.type === 'bible') setPassage(group ?? 'A', anchorPassage(item.anchor));
  };

  return (
    <div className="collection-view">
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
        {list.length > 0 && <AddToBookButton className="col-icon" blocks={() => blocksForAnchors(list.map((i) => i.anchor), defaultVersion)} />}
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
      </div>
      {error && <p className="error col-small collection-error">{error}</p>}
      {items.data && list.length === 0 && <p className="muted collection-empty">{t('collections.noItems')}</p>}
      <MeasuredList
        as="ol"
        className="collection-items"
        scroll="parent"
        count={list.length}
        estimate={96}
        itemKey={(i) => list[i]!.id}
        onRange={onRange}
        render={(i) => {
          const item = list[i]!;
          const q = previews[item.id];
          return (
            <div
              className={`collection-entry${dragging === i ? ' dragging' : ''}`}
              data-n={i + 1}
              draggable
              onDragStart={() => setDragging(i)}
              onDragEnd={() => setDragging(null)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => {
                if (dragging !== null && dragging !== i) void reorder(dragging, i);
                setDragging(null);
              }}
            >
              <div className="entry-main">
                <button type="button" className="entry-ref" onClick={() => open(item)}>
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
              </div>
              <div className="entry-actions">
                <button type="button" className="col-icon" title={t('collections.up')} aria-label={t('collections.up')} disabled={i === 0} onClick={() => void reorder(i, i - 1)}>
                  <ArrowUp size={14} />
                </button>
                <button type="button" className="col-icon" title={t('collections.down')} aria-label={t('collections.down')} disabled={i === list.length - 1} onClick={() => void reorder(i, i + 1)}>
                  <ArrowDown size={14} />
                </button>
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

/** Remark of an entry, saved when leaving the field. */
function LabelInput({ item }: { item: CollectionItem }) {
  const t = useT();
  const [value, setValue] = useState(item.label);
  useEffect(() => setValue(item.label), [item.label]);
  // The list is virtualised: a row scrolled out of view unmounts without a blur, so save then.
  const pending = useRef({ value, label: item.label });
  pending.current = { value, label: item.label };
  useEffect(
    () => () => {
      const p = pending.current;
      if (p.value !== p.label) userApi.updateCollectionItem(item.id, p.value).catch(() => undefined);
    },
    [item.id],
  );
  return (
    <input
      className="entry-label"
      value={value}
      placeholder={t('collections.label')}
      aria-label={t('collections.label')}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => {
        if (value !== item.label) void userApi.updateCollectionItem(item.id, value);
      }}
    />
  );
}
