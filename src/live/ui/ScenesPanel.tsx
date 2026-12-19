/**
 * Scene list of the Live Studio (1.0.0 package B, OBS "Scenes" dock). A click puts the scene on
 * air (quick mode; the editor edits that scene), or into the preview in studio mode (package I,
 * `studio.ts`; the editor edits the preview, "Transition" takes it to program); add, duplicate,
 * rename (double-click, F2 or the menu), reorder (grip or Alt+↑/↓), remove. Adding or duplicating
 * off air (in studio mode: always) switches the edited scene to the new one; on air in quick mode
 * the program stays. The scene on air cannot be removed while live. Every change except the
 * switch is an undo step of the editor.
 */
import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { ArrowDown, ArrowUp, Copy, GripVertical, Plus, Trash2 } from 'lucide-react';
import { addTexts, useT } from '../../app/i18n';
import { addScene, duplicateScene, editedScene, moveScene, removeScene, renameScene } from '../scene/edit';
import { newId, studioOf, type LiveShow, type Scene } from '../scene/model';
import { useLive, useLiveStore, type LiveStore } from '../store';
import { selectScene, takeScene } from '../studio';
import { editScenes, EditorMenu, RenameField, useRowDrag, type MenuLine } from './CanvasEditor';
import './CanvasEditor.css';

addTexts({
  de: {
    'live.scenes.title': 'Szenen',
    'live.scenes.default': 'Szene {n}',
    'live.scenes.copyName': '{name} (Kopie)',
    'live.scenes.add': 'Szene hinzufügen',
    'live.scenes.duplicate': 'Szene duplizieren',
    'live.scenes.remove': 'Szene entfernen',
    'live.scenes.up': 'Nach oben',
    'live.scenes.down': 'Nach unten',
    'live.scenes.rename': 'Umbenennen',
    'live.scenes.renameLabel': 'Name der Szene',
    'live.scenes.onAir': 'Live',
    'live.scenes.menu': 'Szene {name}',
    'live.scenes.program': 'Programm',
    'live.scenes.preview': 'Vorschau',
  },
  en: {
    'live.scenes.title': 'Scenes',
    'live.scenes.default': 'Scene {n}',
    'live.scenes.copyName': '{name} (copy)',
    'live.scenes.add': 'Add scene',
    'live.scenes.duplicate': 'Duplicate scene',
    'live.scenes.remove': 'Remove scene',
    'live.scenes.up': 'Move up',
    'live.scenes.down': 'Move down',
    'live.scenes.rename': 'Rename',
    'live.scenes.renameLabel': 'Scene name',
    'live.scenes.onAir': 'Live',
    'live.scenes.menu': 'Scene {name}',
    'live.scenes.program': 'Program',
    'live.scenes.preview': 'Preview',
  },
  pl: {
    'live.scenes.title': 'Sceny',
    'live.scenes.default': 'Scena {n}',
    'live.scenes.copyName': '{name} (kopia)',
    'live.scenes.add': 'Dodaj scenę',
    'live.scenes.duplicate': 'Powiel scenę',
    'live.scenes.remove': 'Usuń scenę',
    'live.scenes.up': 'W górę',
    'live.scenes.down': 'W dół',
    'live.scenes.rename': 'Zmień nazwę',
    'live.scenes.renameLabel': 'Nazwa sceny',
    'live.scenes.onAir': 'Na żywo',
    'live.scenes.menu': 'Scena {name}',
    'live.scenes.program': 'Program',
    'live.scenes.preview': 'Podgląd',
  },
});

type T = (key: string, vars?: Record<string, string | number>) => string;

/** Name of a scene: its own, else "Scene n" by its place in the list. */
export function sceneLabel(scene: Scene, show: LiveShow, t: T): string {
  return scene.name || t('live.scenes.default', { n: show.scenes.indexOf(scene) + 1 });
}

/** "Scene n" with the first n no other scene shows. */
function newSceneName(show: LiveShow, t: T): string {
  const taken = new Set(show.scenes.map((s) => sceneLabel(s, show, t)));
  for (let n = show.scenes.length + 1; ; n++) {
    const name = t('live.scenes.default', { n });
    if (!taken.has(name)) return name;
  }
}

/**
 * Makes a new scene the edited one (no undo step): the preview in studio mode, else the program
 * with a cut (a new scene is not a take).
 */
function switchTo(store: LiveStore, sceneId: string): void {
  const show = store.getState().show;
  if (studioOf(show).on) selectScene(store, sceneId);
  else takeScene(store, sceneId, { ...studioOf(show).transition, kind: 'cut' });
}

export function ScenesPanel() {
  const t = useT();
  const store = useLiveStore();
  const show = useLive((s) => s.show);
  const phase = useLive((s) => s.phase);
  const listRef = useRef<HTMLUListElement>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; sceneId: string } | null>(null);
  const offAir = phase === 'off';
  const live = phase === 'live';
  const studioOn = studioOf(show).on;
  // The edited scene: the one on air, or the preview in studio mode.
  const program = editedScene(show).id;
  const onAir = show.programSceneId;
  const at = show.scenes.findIndex((s) => s.id === program);

  const { grip, rowClass } = useRowDrag(listRef, (from, to) => {
    const id = show.scenes[from]?.id;
    if (id) editScenes(store, (s) => moveScene(s, id, to));
  });

  const canRemove = (id: string) => show.scenes.length > 1 && !(id === onAir && !offAir);
  const add = () => {
    const id = newId();
    editScenes(store, (s) => addScene(s, newSceneName(s, t), id));
    if (offAir || studioOn) switchTo(store, id);
  };
  const duplicate = (sceneId: string) => {
    const scene = show.scenes.find((s) => s.id === sceneId);
    if (!scene) return;
    const id = newId();
    editScenes(store, (s) => duplicateScene(s, sceneId, id, t('live.scenes.copyName', { name: sceneLabel(scene, s, t) })));
    if (offAir || studioOn) switchTo(store, id);
  };
  const remove = (sceneId: string) => {
    if (canRemove(sceneId)) editScenes(store, (s) => removeScene(s, sceneId));
  };
  const shift = (sceneId: string, delta: number) => editScenes(store, (s) => moveScene(s, sceneId, s.scenes.findIndex((x) => x.id === sceneId) + delta));
  const rename = (scene: Scene, label: string, name: string | null) => {
    setRenaming(null);
    // Unchanged text keeps the numbered default.
    if (name === null || (!scene.name && name.trim() === label)) return;
    editScenes(store, (s) => renameScene(s, scene.id, name));
  };

  const menuLines = (sceneId: string): MenuLine[] => {
    const i = show.scenes.findIndex((s) => s.id === sceneId);
    return [
      { id: 'rename', label: t('live.scenes.rename'), run: () => setRenaming(sceneId) },
      { id: 'duplicate', label: t('live.scenes.duplicate'), run: () => duplicate(sceneId) },
      null,
      { id: 'up', label: t('live.scenes.up'), disabled: i <= 0, run: () => shift(sceneId, -1) },
      { id: 'down', label: t('live.scenes.down'), disabled: i >= show.scenes.length - 1, run: () => shift(sceneId, 1) },
      null,
      { id: 'remove', label: t('live.scenes.remove'), disabled: !canRemove(sceneId), run: () => remove(sceneId) },
    ];
  };

  const onNameKey = (e: ReactKeyboardEvent<HTMLButtonElement>, scene: Scene, index: number) => {
    if (e.metaKey || e.ctrlKey) return;
    if (e.key === 'F2') {
      e.preventDefault();
      setRenaming(scene.id);
    } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.altKey) {
      e.preventDefault();
      shift(scene.id, e.key === 'ArrowUp' ? -1 : 1);
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      // Moves focus only: a scene goes on air with Enter or a click, never by browsing the list.
      e.preventDefault();
      listRef.current?.querySelectorAll<HTMLButtonElement>('.live-list-name')[index + (e.key === 'ArrowUp' ? -1 : 1)]?.focus();
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      remove(scene.id);
    } else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault();
      const r = e.currentTarget.getBoundingClientRect();
      setMenu({ sceneId: scene.id, x: r.left + 12, y: r.bottom });
    }
  };

  const menuScene = menu ? show.scenes.find((s) => s.id === menu.sceneId) : undefined;

  return (
    <section className="live-dock-panel" aria-labelledby="live-scenes-title">
      <div className="live-dock-head">
        <h2 id="live-scenes-title">{t('live.scenes.title')}</h2>
        <button type="button" aria-label={t('live.scenes.add')} title={t('live.scenes.add')} onClick={add}>
          <Plus size={15} />
        </button>
        <button type="button" aria-label={t('live.scenes.duplicate')} title={t('live.scenes.duplicate')} onClick={() => duplicate(program)}>
          <Copy size={15} />
        </button>
        <button type="button" disabled={at <= 0} aria-label={t('live.scenes.up')} title={t('live.scenes.up')} onClick={() => shift(program, -1)}>
          <ArrowUp size={15} />
        </button>
        <button type="button" disabled={at >= show.scenes.length - 1} aria-label={t('live.scenes.down')} title={t('live.scenes.down')} onClick={() => shift(program, 1)}>
          <ArrowDown size={15} />
        </button>
        <button type="button" disabled={!canRemove(program)} aria-label={t('live.scenes.remove')} title={t('live.scenes.remove')} onClick={() => remove(program)}>
          <Trash2 size={15} />
        </button>
      </div>
      <ul className="live-list" ref={listRef} aria-labelledby="live-scenes-title">
        {show.scenes.map((scene, index) => {
          const label = sceneLabel(scene, show, t);
          const current = scene.id === program;
          return (
            <li key={scene.id} className={`${current ? 'is-selected' : ''} ${rowClass(index)}`.trim()}>
              <span className="live-list-grip" aria-hidden="true" {...grip(index)}>
                <GripVertical size={14} />
              </span>
              {renaming === scene.id ? (
                <RenameField value={label} label={t('live.scenes.renameLabel')} onDone={(name) => rename(scene, label, name)} />
              ) : (
                <button
                  type="button"
                  className="live-list-name"
                  aria-current={current ? 'true' : undefined}
                  onClick={() => selectScene(store, scene.id)}
                  onDoubleClick={() => setRenaming(scene.id)}
                  onKeyDown={(e) => onNameKey(e, scene, index)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setMenu({ sceneId: scene.id, x: e.clientX, y: e.clientY });
                  }}
                >
                  <span>{label}</span>
                  {scene.id === onAir && (live || studioOn) ? (
                    <span className="live-list-onair" data-studio={studioOn ? 'program' : undefined}>
                      {t(live ? 'live.scenes.onAir' : 'live.scenes.program')}
                    </span>
                  ) : null}
                  {studioOn && current && scene.id !== onAir ? <span className="live-list-preview">{t('live.scenes.preview')}</span> : null}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {menu && menuScene ? (
        <EditorMenu lines={menuLines(menu.sceneId)} label={t('live.scenes.menu', { name: sceneLabel(menuScene, show, t) })} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />
      ) : null}
    </section>
  );
}
