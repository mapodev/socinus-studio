/**
 * Layers of the scene being edited (1.0.0 package B; OBS calls them the scene's sources), front
 * layer first: eye (shown in every format), lock, inline rename (double-click, F2 or the menu),
 * reorder by dragging the grip or with Alt+↑/↓, ↑/↓ to move the selection, Delete to remove,
 * right-click or Shift+F10 for the item menu. The selection is the canvas editor's. "Add source"
 * is a placeholder until the sources package supplies it (`provideAddSource`).
 */
import { useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { ArrowDown, ArrowUp, Eye, EyeOff, GripVertical, Link2, Lock, LockOpen, Plus, Trash2 } from 'lucide-react';
import { addTexts, useT } from '../../app/i18n';
import { editedFormat, editedScene, linkedFrom, moveItem, removeItem, renameItem, setItemLocked, setItemVisible } from '../scene/edit';
import { layoutFor } from '../scene/model';
import { useLive, useLiveStore } from '../store';
import { editScenes, EditorMenu, formatName, itemLabel, itemMenu, patchEditor, RenameField, useRowDrag } from './CanvasEditor';
import './CanvasEditor.css';

addTexts({
  de: {
    'live.layers.title': 'Ebenen',
    'live.layers.empty': 'Diese Szene hat noch keine Ebenen.',
    'live.layers.add': 'Quelle hinzufügen',
    'live.layers.addSoon': 'Quelle hinzufügen (noch nicht verfügbar)',
    'live.layers.forward': 'Eine Ebene nach vorn',
    'live.layers.backward': 'Eine Ebene nach hinten',
    'live.layers.remove': 'Ebene entfernen',
    'live.layers.visible': '{name} sichtbar',
    'live.layers.locked': '{name} gesperrt',
    'live.layers.rename': 'Name der Ebene',
    'live.layers.hiddenIn': 'In {format} ausgeblendet',
  },
  en: {
    'live.layers.title': 'Layers',
    'live.layers.empty': 'This scene has no layers yet.',
    'live.layers.add': 'Add source',
    'live.layers.addSoon': 'Add source (not available yet)',
    'live.layers.forward': 'Bring forward',
    'live.layers.backward': 'Send backward',
    'live.layers.remove': 'Remove layer',
    'live.layers.visible': '{name} visible',
    'live.layers.locked': '{name} locked',
    'live.layers.rename': 'Layer name',
    'live.layers.hiddenIn': 'Hidden in {format}',
  },
  pl: {
    'live.layers.title': 'Warstwy',
    'live.layers.empty': 'Ta scena nie ma jeszcze warstw.',
    'live.layers.add': 'Dodaj źródło',
    'live.layers.addSoon': 'Dodaj źródło (jeszcze niedostępne)',
    'live.layers.forward': 'Przesuń do przodu',
    'live.layers.backward': 'Przesuń do tyłu',
    'live.layers.remove': 'Usuń warstwę',
    'live.layers.visible': '{name} – widoczna',
    'live.layers.locked': '{name} – zablokowana',
    'live.layers.rename': 'Nazwa warstwy',
    'live.layers.hiddenIn': 'Ukryta w {format}',
  },
});

/** Opens the source picker for a scene; `at` = client point of the button (for a popup). */
export type AddSource = (sceneId: string, at: { x: number; y: number }) => void;

let addSource: AddSource | null = null;
const addSourceListeners = new Set<() => void>();

/** The sources package supplies the "Add source" action of the layer list (`null` removes it). */
export function provideAddSource(fn: AddSource | null): void {
  addSource = fn;
  addSourceListeners.forEach((l) => l());
}

const subscribeAddSource = (l: () => void) => {
  addSourceListeners.add(l);
  return () => void addSourceListeners.delete(l);
};

export function LayersPanel() {
  const t = useT();
  const store = useLiveStore();
  const show = useLive((s) => s.show);
  const editor = useLive((s) => s.editor);
  const add = useSyncExternalStore(subscribeAddSource, () => addSource);
  const listRef = useRef<HTMLUListElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; itemId: string } | null>(null);

  const scene = editedScene(show);
  const format = editedFormat(show, editor);
  /** Front first (the end of `Scene.items` is drawn on top). */
  const rows = scene.items.slice().reverse();
  const top = rows.length - 1;
  const selected = rows.find((i) => i.id === editor.selected) ?? null;
  const at = selected ? scene.items.indexOf(selected) : -1;

  const { grip, rowClass } = useRowDrag(listRef, (from, to) => {
    const id = rows[from]?.id;
    if (id) editScenes(store, (s) => moveItem(s, scene.id, id, top - to));
  });

  const select = (id: string | null) => patchEditor(store, { selected: id });
  const shift = (id: string, delta: number) =>
    editScenes(store, (s) => {
      const sc = editedScene(s);
      const i = sc.items.findIndex((x) => x.id === id);
      return i < 0 ? s : moveItem(s, sc.id, id, i + delta);
    });
  const remove = (id: string) => {
    editScenes(store, (s) => removeItem(s, scene.id, id));
    if (store.getState().editor.selected === id) select(null);
  };
  const focusRow = (index: number) => listRef.current?.querySelectorAll<HTMLButtonElement>('.live-list-name')[index]?.focus();

  const onNameKey = (e: ReactKeyboardEvent<HTMLButtonElement>, id: string, index: number) => {
    if (e.metaKey || e.ctrlKey) return;
    if (e.key === 'F2') {
      e.preventDefault();
      patchEditor(store, { selected: id, renaming: id });
    } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.altKey) {
      e.preventDefault();
      shift(id, e.key === 'ArrowUp' ? 1 : -1);
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const next = rows[index + (e.key === 'ArrowUp' ? -1 : 1)];
      if (next) {
        select(next.id);
        focusRow(index + (e.key === 'ArrowUp' ? -1 : 1));
      }
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      remove(id);
    } else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault();
      const r = e.currentTarget.getBoundingClientRect();
      select(id);
      setMenu({ itemId: id, x: r.left + 12, y: r.bottom });
    }
  };

  const rename = (id: string, label: string, name: string | null) => {
    patchEditor(store, { renaming: null });
    const item = scene.items.find((i) => i.id === id);
    // Unchanged text keeps following the source's name.
    if (name === null || !item || (!item.name && name.trim() === label)) return;
    editScenes(store, (s) => renameItem(s, scene.id, id, name));
  };

  const menuItem = menu ? scene.items.find((i) => i.id === menu.itemId) : undefined;

  return (
    <section className="live-dock-panel" aria-labelledby="live-layers-title">
      <div className="live-dock-head">
        <h2 id="live-layers-title">{t('live.layers.title')}</h2>
        <button
          type="button"
          disabled={!add}
          aria-label={t(add ? 'live.layers.add' : 'live.layers.addSoon')}
          title={t(add ? 'live.layers.add' : 'live.layers.addSoon')}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            add?.(scene.id, { x: r.left, y: r.bottom });
          }}
        >
          <Plus size={15} />
        </button>
        <button type="button" disabled={!selected || at === top} aria-label={t('live.layers.forward')} title={t('live.layers.forward')} onClick={() => selected && shift(selected.id, 1)}>
          <ArrowUp size={15} />
        </button>
        <button type="button" disabled={!selected || at <= 0} aria-label={t('live.layers.backward')} title={t('live.layers.backward')} onClick={() => selected && shift(selected.id, -1)}>
          <ArrowDown size={15} />
        </button>
        <button type="button" disabled={!selected} aria-label={t('live.layers.remove')} title={t('live.layers.remove')} onClick={() => selected && remove(selected.id)}>
          <Trash2 size={15} />
        </button>
      </div>
      {rows.length === 0 ? <p className="live-list-empty">{t('live.layers.empty')}</p> : null}
      <ul className="live-list" ref={listRef} aria-labelledby="live-layers-title">
        {rows.map((item, index) => {
          const label = itemLabel(item, show, t);
          const layout = layoutFor(item, format, show.formats);
          const from = linkedFrom(item, format, show.formats);
          const isSelected = item.id === editor.selected;
          return (
            <li key={item.id} className={`${isSelected ? 'is-selected' : ''} ${rowClass(index)}`.trim()}>
              <span className="live-list-grip" aria-hidden="true" {...grip(index)}>
                <GripVertical size={14} />
              </span>
              <button
                type="button"
                className="live-list-toggle"
                aria-pressed={item.visible}
                aria-label={t('live.layers.visible', { name: label })}
                title={t(item.visible ? 'live.editor.hide' : 'live.editor.show')}
                onClick={() => editScenes(store, (s) => setItemVisible(s, scene.id, item.id, !item.visible))}
              >
                {item.visible ? <Eye size={14} /> : <EyeOff size={14} />}
              </button>
              <button
                type="button"
                className="live-list-toggle"
                aria-pressed={item.locked}
                aria-label={t('live.layers.locked', { name: label })}
                title={t(item.locked ? 'live.editor.unlock' : 'live.editor.lock')}
                onClick={() => editScenes(store, (s) => setItemLocked(s, scene.id, item.id, !item.locked))}
              >
                {item.locked ? <Lock size={14} /> : <LockOpen size={14} />}
              </button>
              {editor.renaming === item.id ? (
                <RenameField value={item.name || label} label={t('live.layers.rename')} onDone={(name) => rename(item.id, label, name)} />
              ) : (
                <button
                  type="button"
                  className={item.visible && !layout.hidden ? 'live-list-name' : 'live-list-name is-hidden'}
                  aria-pressed={isSelected}
                  title={layout.hidden ? t('live.layers.hiddenIn', { format: formatName(format, show.formats) }) : undefined}
                  onClick={() => select(item.id)}
                  onDoubleClick={() => patchEditor(store, { selected: item.id, renaming: item.id })}
                  onKeyDown={(e) => onNameKey(e, item.id, index)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    select(item.id);
                    setMenu({ itemId: item.id, x: e.clientX, y: e.clientY });
                  }}
                >
                  <span>{label}</span>
                  {from ? (
                    <span className="live-list-badge" title={t('live.editor.linked', { format: formatName(from, show.formats) })}>
                      <Link2 size={12} aria-hidden="true" />
                    </span>
                  ) : null}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {menu && menuItem ? (
        <EditorMenu
          lines={itemMenu(store, menu.itemId, t, () => patchEditor(store, { selected: menu.itemId, renaming: menu.itemId }))}
          label={t('live.editor.menu', { name: itemLabel(menuItem, show, t) })}
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </section>
  );
}
