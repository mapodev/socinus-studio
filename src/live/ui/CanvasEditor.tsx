/**
 * Canvas editor of the Live Studio (docs/livestream/PLAN.md §2.2, 1.0.0 package B), OBS-style.
 *
 * - `CanvasEditor`: overlay over the preview canvas (DOM and SVG, never in the broadcast picture).
 *   It sits in `PreviewPanel`'s canvas wrap and assumes the picture of the edited format is
 *   letterboxed and centred there. Click selects (the topmost item; the selected one keeps the
 *   pointer while under it), drag moves, eight handles resize (Shift keeps the aspect, Alt crops
 *   like OBS), the round handle rotates (Shift: 15° steps), arrows nudge (Shift ×10), Delete
 *   removes, Escape cancels a drag, right-click opens the item menu. Snapping to edges, centre,
 *   safe areas, TikTok/Shorts zones and the other items, with visible guides; Cmd/Ctrl skips it.
 * - `EditorToolbar`: the format being edited (each item has a layout per format; a derived one
 *   follows the nearest other format until it is edited here), snapping, safe areas, platform
 *   zone, transform actions, undo and redo.
 * - Shared with `LayersPanel` and `ScenesPanel`: `editScenes` (an edit with its undo step), the item
 *   menu and its popup (`EditorMenu`, local: the app's context menu framework needs the workspace's
 *   action registry and native menu permissions this window does not have), labels, row dragging.
 *
 * Undo and redo are the editor's own (`scene/edit.ts`). ⌘Z/⇧⌘Z (Ctrl+Z, Ctrl+Shift+Z, Ctrl+Y) are
 * always taken here: on macOS the Edit menu owns ⌘Z and would hand it to a workspace window, i.e.
 * to the app timeline (ADR 0003), which must never run from this window. In a text field they
 * undo its typing instead.
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, Crosshair, Frame, Link2, Magnet, Maximize, Minimize, Redo2, RotateCcw, RotateCw, Scan, StretchHorizontal, Undo2 } from 'lucide-react';
import { addTexts, useT } from '../../app/i18n';
import { PLATFORM } from '../../app/platform';
import {
  applyTransform,
  canRedo,
  canRelink,
  canUndo,
  commitEdit,
  cropLayout,
  editedFormat,
  editedScene,
  editorTargets,
  HANDLE_DIRS,
  linkedFrom,
  moveLayout,
  nudgeLayout,
  orderItem,
  redoEdit,
  relinkLayout,
  removeItem,
  resizeLayout,
  revertEdit,
  rotateLayout,
  ROTATE_STEP,
  setHiddenIn,
  setItemLayout,
  setItemLocked,
  setItemVisible,
  undoEdit,
  type DragResult,
  type EditorState,
  type OrderAction,
  type ResizeHandle,
  type TransformAction,
} from '../scene/edit';
import { handlePoints, hitHandle, type Handle } from '../scene/hit';
import { isDrawn, layoutFor, type CanvasFormat, type ItemLayout, type LiveShow, type SceneItem } from '../scene/model';
import { insetRect, PLATFORM_ZONES, SAFE_AREAS, type Guide, type SnapTargets } from '../scene/snap';
import { boxOf, canvasToPreview, containsPoint, cornersOf, fitViewport, previewToCanvas, rectToPreview, type Point, type Rect, type Size } from '../scene/transform';
import { useLive, useLiveStore, type LiveStore } from '../store';
import './CanvasEditor.css';

addTexts({
  de: {
    'live.editor.canvas': 'Bildfläche bearbeiten',
    'live.editor.toolbar': 'Bildfläche',
    'live.editor.format': 'Bearbeitetes Format',
    'live.editor.formatOnAir': '{label} ({size}) – wird gesendet',
    'live.editor.formatOff': '{label} ({size}) – wird nicht gesendet',
    'live.editor.snap': 'Einrasten (Cmd/Strg beim Ziehen hält es an)',
    'live.editor.safeAreas': 'Sichere Bereiche zeigen',
    'live.editor.platform': 'Bedienelemente der App',
    'live.editor.platform.none': 'Keine App',
    'live.editor.platform.tiktok': 'TikTok',
    'live.editor.platform.shorts': 'YouTube Shorts',
    'live.editor.undo': 'Rückgängig',
    'live.editor.redo': 'Wiederholen',
    'live.editor.linked': 'Folgt {format}',
    'live.editor.linkedHint': 'Die Anordnung in diesem Format folgt {format}, bis Sie sie hier ändern.',
    'live.editor.selected': 'Ausgewählt: {name}',
    'live.editor.menu': 'Ebene {name}',
    'live.editor.rename': 'Umbenennen',
    'live.editor.show': 'Einblenden',
    'live.editor.hide': 'Ausblenden',
    'live.editor.lock': 'Sperren',
    'live.editor.unlock': 'Entsperren',
    'live.editor.order': 'Reihenfolge',
    'live.editor.front': 'Ganz nach vorn',
    'live.editor.forward': 'Eine Ebene nach vorn',
    'live.editor.backward': 'Eine Ebene nach hinten',
    'live.editor.back': 'Ganz nach hinten',
    'live.editor.transform': 'Transformieren',
    'live.editor.fit': 'Ins Bild einpassen',
    'live.editor.fill': 'Bild füllen',
    'live.editor.stretch': 'Aufs Bild strecken',
    'live.editor.centre': 'Zentrieren',
    'live.editor.rotateRight': 'Um 90° nach rechts drehen',
    'live.editor.rotateLeft': 'Um 90° nach links drehen',
    'live.editor.rotate180': 'Um 180° drehen',
    'live.editor.resetCrop': 'Zuschnitt zurücksetzen',
    'live.editor.reset': 'Transformation zurücksetzen',
    'live.editor.hideIn': 'In {format} ausblenden',
    'live.editor.showIn': 'In {format} einblenden',
    'live.editor.relink': 'Anordnung wieder mit den anderen Formaten verknüpfen',
    'live.editor.remove': 'Aus der Szene entfernen',
    'live.kind.camera': 'Kamera',
    'live.kind.screen': 'Bildschirm',
    'live.kind.image': 'Bild',
    'live.kind.slideshow': 'Diashow',
    'live.kind.video': 'Videodatei',
    'live.kind.colour': 'Farbfläche',
    'live.kind.text': 'Text',
    'live.kind.verse': 'Bibelvers',
    'live.kind.slide': 'Folie',
    'live.kind.quiz': 'Bibelquiz',
  },
  en: {
    'live.editor.canvas': 'Edit the canvas',
    'live.editor.toolbar': 'Canvas',
    'live.editor.format': 'Format being edited',
    'live.editor.formatOnAir': '{label} ({size}) – streamed',
    'live.editor.formatOff': '{label} ({size}) – not streamed',
    'live.editor.snap': 'Snapping (hold Cmd/Ctrl while dragging to skip it)',
    'live.editor.safeAreas': 'Show safe areas',
    'live.editor.platform': 'App controls',
    'live.editor.platform.none': 'No app',
    'live.editor.platform.tiktok': 'TikTok',
    'live.editor.platform.shorts': 'YouTube Shorts',
    'live.editor.undo': 'Undo',
    'live.editor.redo': 'Redo',
    'live.editor.linked': 'Follows {format}',
    'live.editor.linkedHint': 'The layout in this format follows {format} until you change it here.',
    'live.editor.selected': 'Selected: {name}',
    'live.editor.menu': 'Layer {name}',
    'live.editor.rename': 'Rename',
    'live.editor.show': 'Show',
    'live.editor.hide': 'Hide',
    'live.editor.lock': 'Lock',
    'live.editor.unlock': 'Unlock',
    'live.editor.order': 'Order',
    'live.editor.front': 'Bring to front',
    'live.editor.forward': 'Bring forward',
    'live.editor.backward': 'Send backward',
    'live.editor.back': 'Send to back',
    'live.editor.transform': 'Transform',
    'live.editor.fit': 'Fit to canvas',
    'live.editor.fill': 'Fill canvas',
    'live.editor.stretch': 'Stretch to canvas',
    'live.editor.centre': 'Centre',
    'live.editor.rotateRight': 'Rotate 90° clockwise',
    'live.editor.rotateLeft': 'Rotate 90° counter-clockwise',
    'live.editor.rotate180': 'Rotate 180°',
    'live.editor.resetCrop': 'Reset crop',
    'live.editor.reset': 'Reset transform',
    'live.editor.hideIn': 'Hide in {format}',
    'live.editor.showIn': 'Show in {format}',
    'live.editor.relink': 'Link the layout to the other formats again',
    'live.editor.remove': 'Remove from scene',
    'live.kind.camera': 'Camera',
    'live.kind.screen': 'Screen',
    'live.kind.image': 'Image',
    'live.kind.slideshow': 'Slideshow',
    'live.kind.video': 'Video',
    'live.kind.colour': 'Colour',
    'live.kind.text': 'Text',
    'live.kind.verse': 'Bible verse',
    'live.kind.slide': 'Slide',
    'live.kind.quiz': 'Bible quiz',
  },
  pl: {
    'live.editor.canvas': 'Edycja kadru',
    'live.editor.toolbar': 'Kadr',
    'live.editor.format': 'Edytowany format',
    'live.editor.formatOnAir': '{label} ({size}) – nadawany',
    'live.editor.formatOff': '{label} ({size}) – nienadawany',
    'live.editor.snap': 'Przyciąganie (Cmd/Ctrl podczas przeciągania je pomija)',
    'live.editor.safeAreas': 'Pokaż obszary bezpieczne',
    'live.editor.platform': 'Elementy sterujące aplikacji',
    'live.editor.platform.none': 'Bez aplikacji',
    'live.editor.platform.tiktok': 'TikTok',
    'live.editor.platform.shorts': 'YouTube Shorts',
    'live.editor.undo': 'Cofnij',
    'live.editor.redo': 'Ponów',
    'live.editor.linked': 'Jak {format}',
    'live.editor.linkedHint': 'Układ w tym formacie podąża za {format}, dopóki go tu nie zmienisz.',
    'live.editor.selected': 'Zaznaczono: {name}',
    'live.editor.menu': 'Warstwa {name}',
    'live.editor.rename': 'Zmień nazwę',
    'live.editor.show': 'Pokaż',
    'live.editor.hide': 'Ukryj',
    'live.editor.lock': 'Zablokuj',
    'live.editor.unlock': 'Odblokuj',
    'live.editor.order': 'Kolejność',
    'live.editor.front': 'Na wierzch',
    'live.editor.forward': 'Przesuń do przodu',
    'live.editor.backward': 'Przesuń do tyłu',
    'live.editor.back': 'Na spód',
    'live.editor.transform': 'Przekształć',
    'live.editor.fit': 'Dopasuj do kadru',
    'live.editor.fill': 'Wypełnij kadr',
    'live.editor.stretch': 'Rozciągnij na kadr',
    'live.editor.centre': 'Wyśrodkuj',
    'live.editor.rotateRight': 'Obróć o 90° w prawo',
    'live.editor.rotateLeft': 'Obróć o 90° w lewo',
    'live.editor.rotate180': 'Obróć o 180°',
    'live.editor.resetCrop': 'Resetuj przycięcie',
    'live.editor.reset': 'Resetuj przekształcenie',
    'live.editor.hideIn': 'Ukryj w {format}',
    'live.editor.showIn': 'Pokaż w {format}',
    'live.editor.relink': 'Połącz układ ponownie z innymi formatami',
    'live.editor.remove': 'Usuń ze sceny',
    'live.kind.camera': 'Kamera',
    'live.kind.screen': 'Ekran',
    'live.kind.image': 'Obraz',
    'live.kind.slideshow': 'Pokaz slajdów',
    'live.kind.video': 'Wideo',
    'live.kind.colour': 'Kolor',
    'live.kind.text': 'Tekst',
    'live.kind.verse': 'Werset biblijny',
    'live.kind.slide': 'Slajd',
    'live.kind.quiz': 'Quiz biblijny',
  },
});

type T = (key: string, vars?: Record<string, string | number>) => string;

/** Handle square, hit radius, rotation handle above the top edge, snapping distance: screen pixels. */
const HANDLE = 8;
const HIT = 9;
const ROTATE_OFFSET = 26;
const SNAP_PX = 8;
/** A press that moves less than this (screen pixels) is a click, not a drag. */
const CLICK_SLOP = 3;
/** Arrow-key nudges of one item within this time are one undo step. */
const NUDGE_MERGE_MS = 1000;

// ---------------------------------------------------------------------------------------------
// Shared helpers (layers and scenes panels).

/** Applies an edit of `store.show` as one undo step of the editor (nothing when it changes nothing). */
export function editScenes(store: LiveStore, fn: (show: LiveShow, editor: EditorState) => LiveShow, key: string | null = null, mergeMs?: number): void {
  const s = store.getState();
  const next = commitEdit(s, fn(s.show, s.editor), key, Date.now(), mergeMs);
  if (next) store.setState(next);
}

export function patchEditor(store: LiveStore, patch: Partial<EditorState>): void {
  store.setState((s) => ({ editor: { ...s.editor, ...patch } }));
}

/** Undo or redo of the editor; the selection is dropped if its item is gone. */
export function stepHistory(store: LiveStore, dir: 'undo' | 'redo'): void {
  const s = store.getState();
  const r = (dir === 'undo' ? undoEdit : redoEdit)(s.show, s.editor.history, Date.now());
  if (!r) return;
  const kept = editedScene(r.show).items.some((i) => i.id === s.editor.selected);
  store.setState({ show: r.show, editor: { ...s.editor, history: r.history, selected: kept ? s.editor.selected : null } });
}

/** A transform action on an item of the edited scene, in the edited format (locked items stay). */
export function transformItem(store: LiveStore, itemId: string, action: TransformAction): void {
  editScenes(store, (show, editor) => {
    const format = editedFormat(show, editor);
    const scene = editedScene(show);
    const item = scene.items.find((i) => i.id === itemId);
    if (!item || item.locked) return show;
    return setItemLayout(show, scene.id, itemId, format.id, applyTransform(layoutFor(item, format, show.formats), action, format.base));
  });
}

/** Name of an item: its own, else its source's, else the source kind's. */
export function itemLabel(item: SceneItem, show: LiveShow, t: T): string {
  if (item.name) return item.name;
  const source = show.sources.find((s) => s.id === item.sourceId);
  if (!source) return item.id;
  return source.name || t(`live.kind.${source.kind}`);
}

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

/** "16:9", "9:16", "1:1", or the size for unusual aspects. */
export function aspectLabel(size: Size): string {
  const g = gcd(size.w, size.h) || 1;
  const w = size.w / g;
  const h = size.h / g;
  return w <= 32 && h <= 32 ? `${w}:${h}` : `${size.w}×${size.h}`;
}

/** Short name of a format: its own name, else its aspect (with the size if two share it). */
export function formatName(f: CanvasFormat, formats: readonly CanvasFormat[]): string {
  if (f.name) return f.name;
  const label = aspectLabel(f.base);
  const twin = formats.some((o) => o.id !== f.id && !o.name && aspectLabel(o.base) === label);
  return twin ? `${label} ${f.base.w}×${f.base.h}` : label;
}

/** A text field or editor that has its own typing undo. */
function typing(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled;
  if (el instanceof HTMLInputElement) return ['', 'text', 'search', 'email', 'url', 'tel', 'password', 'number'].includes(el.type) && !el.readOnly && !el.disabled;
  return (el as HTMLElement).isContentEditable;
}

/** Shift+F10 or the context-menu key. */
function isMenuKey(e: ReactKeyboardEvent): boolean {
  return !e.metaKey && !e.ctrlKey && !e.altKey && (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey));
}

/** ⌘Z/⇧⌘Z (macOS) or Ctrl+Z/Ctrl+Shift+Z/Ctrl+Y anywhere in the window: see the file comment. */
function useUndoKeys(store: LiveStore): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mac = PLATFORM === 'macos';
      const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      if (!mod || e.altKey) return;
      const key = e.key.toLowerCase();
      const dir = key === 'z' ? (e.shiftKey ? 'redo' : 'undo') : key === 'y' && !mac && !e.shiftKey ? 'redo' : null;
      if (!dir) return;
      e.preventDefault();
      if (typing(document.activeElement)) {
        // execCommand is deprecated but the only way to drive a field's own typing undo.
        document.execCommand(dir);
        return;
      }
      stepHistory(store, dir);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [store]);
}

// ---------------------------------------------------------------------------------------------
// Item menu and its popup.

export interface MenuEntry {
  id: string;
  label: string;
  run?: () => void;
  disabled?: boolean;
  children?: MenuLine[];
}
/** `null` draws a separator. */
export type MenuLine = MenuEntry | null;

/** Entries of an item's menu (canvas and layer list); `rename` starts the inline rename. */
export function itemMenu(store: LiveStore, itemId: string, t: T, rename: () => void): MenuLine[] {
  const s = store.getState();
  const scene = editedScene(s.show);
  const format = editedFormat(s.show, s.editor);
  const item = scene.items.find((i) => i.id === itemId);
  if (!item) return [];
  const at = scene.items.indexOf(item);
  const top = scene.items.length - 1;
  const layout = layoutFor(item, format, s.show.formats);
  const fname = formatName(format, s.show.formats);
  const edit = (fn: (show: LiveShow) => LiveShow) => () => editScenes(store, fn);
  const order = (id: OrderAction, disabled: boolean): MenuEntry => ({ id, label: t(`live.editor.${id}`), disabled, run: edit((x) => orderItem(x, scene.id, itemId, id)) });
  const tr = (id: TransformAction, disabled = item.locked): MenuEntry => ({ id, label: t(`live.editor.${id}`), disabled, run: () => transformItem(store, itemId, id) });
  const cropped = layout.crop.l + layout.crop.t + layout.crop.r + layout.crop.b > 0;
  return [
    { id: 'rename', label: t('live.editor.rename'), run: rename },
    { id: 'visible', label: t(item.visible ? 'live.editor.hide' : 'live.editor.show'), run: edit((x) => setItemVisible(x, scene.id, itemId, !item.visible)) },
    { id: 'lock', label: t(item.locked ? 'live.editor.unlock' : 'live.editor.lock'), run: edit((x) => setItemLocked(x, scene.id, itemId, !item.locked)) },
    null,
    { id: 'order', label: t('live.editor.order'), children: [order('front', at === top), order('forward', at === top), order('backward', at === 0), order('back', at === 0)] },
    {
      id: 'transform',
      label: t('live.editor.transform'),
      disabled: item.locked,
      children: [tr('fit'), tr('fill'), tr('stretch'), tr('centre'), null, tr('rotateRight'), tr('rotateLeft'), tr('rotate180'), null, tr('resetCrop', item.locked || !cropped), tr('reset')],
    },
    null,
    { id: 'hiddenIn', label: t(layout.hidden ? 'live.editor.showIn' : 'live.editor.hideIn', { format: fname }), run: edit((x) => setHiddenIn(x, scene.id, itemId, format, !layout.hidden)) },
    ...(canRelink(item, format.id) ? [{ id: 'relink', label: t('live.editor.relink'), run: edit((x) => relinkLayout(x, scene.id, itemId, format.id)) }] : []),
    null,
    {
      id: 'remove',
      label: t('live.editor.remove'),
      run: () => {
        editScenes(store, (x) => removeItem(x, scene.id, itemId));
        if (store.getState().editor.selected === itemId) patchEditor(store, { selected: null });
      },
    },
  ];
}

interface ListProps {
  lines: MenuLine[];
  label: string;
  x: number;
  y: number;
  /** Left edge of the parent entry: a submenu without room on the right opens to its left. */
  flipX?: number;
  autoFocus: boolean;
  /** Closes this level (`all`: the whole menu). */
  onClose: (all: boolean) => void;
}

function MenuList({ lines, label, x, y, flipX, autoFocus, onClose }: ListProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const [open, setOpen] = useState<{ index: number; x: number; y: number; flipX: number; focus: boolean } | null>(null);
  const buttons = () => [...(ref.current?.querySelectorAll<HTMLButtonElement>(':scope > button:not(:disabled)') ?? [])];

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = x;
    if (left + r.width > vw - 4) left = flipX !== undefined ? flipX - r.width : vw - 4 - r.width;
    const top = y + r.height > vh - 4 ? vh - 4 - r.height : y;
    setPos({ left: Math.max(4, left), top: Math.max(4, top) });
    if (autoFocus) el.querySelector<HTMLButtonElement>(':scope > button:not(:disabled)')?.focus();
  }, [x, y, flipX, autoFocus]);

  const openSub = (index: number, el: HTMLElement, focus: boolean) => {
    const r = el.getBoundingClientRect();
    setOpen({ index, x: r.right - 2, y: r.top - 5, flipX: r.left + 2, focus });
  };

  const activate = (entry: MenuEntry, index: number, el: HTMLElement) => {
    if (entry.disabled) return;
    if (entry.children) return openSub(index, el, true);
    onClose(true);
    entry.run?.();
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.target instanceof Node && !e.currentTarget.contains(e.target)) return;
    const list = buttons();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const focusAt = (i: number) => list[(i + list.length) % list.length]?.focus();
    switch (e.key) {
      case 'ArrowDown':
        focusAt(at + 1);
        break;
      case 'ArrowUp':
        focusAt(at < 0 ? -1 : at - 1);
        break;
      case 'Home':
        focusAt(0);
        break;
      case 'End':
        focusAt(-1);
        break;
      case 'ArrowRight': {
        const el = list[at];
        const index = el ? Number(el.dataset.index) : -1;
        const entry = lines[index];
        if (el && entry?.children) openSub(index, el, true);
        break;
      }
      case 'ArrowLeft':
      case 'Escape':
        if (e.key === 'ArrowLeft' && flipX === undefined) return;
        onClose(false);
        break;
      case 'Tab':
        onClose(true);
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  const sub = open ? lines[open.index] : null;
  return (
    <div ref={ref} className="live-menu" role="menu" aria-label={label} style={{ left: pos.left, top: pos.top }} onKeyDown={onKeyDown}>
      {lines.map((entry, index) =>
        entry === null ? (
          <div key={`sep-${index}`} role="separator" className="live-menu-sep" />
        ) : (
          <button
            key={entry.id}
            type="button"
            role="menuitem"
            tabIndex={-1}
            data-index={index}
            disabled={entry.disabled}
            aria-haspopup={entry.children ? 'menu' : undefined}
            aria-expanded={entry.children ? open?.index === index : undefined}
            className={open?.index === index ? 'live-menu-item is-open' : 'live-menu-item'}
            onClick={(e) => activate(entry, index, e.currentTarget)}
            onPointerEnter={(e) => {
              if (entry.children && !entry.disabled) openSub(index, e.currentTarget, false);
              else if (open) setOpen(null);
            }}
          >
            <span>{entry.label}</span>
            {entry.children ? <ChevronRight size={14} aria-hidden="true" /> : null}
          </button>
        ),
      )}
      {open && sub?.children ? (
        <MenuList
          lines={sub.children}
          label={sub.label}
          x={open.x}
          y={open.y}
          flipX={open.flipX}
          autoFocus={open.focus}
          onClose={(all) => {
            const index = open.index;
            setOpen(null);
            if (all) onClose(true);
            else ref.current?.querySelector<HTMLButtonElement>(`:scope > button[data-index="${index}"]`)?.focus();
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * Popup menu at client point `x/y` (in the body, kept inside the window): ↑/↓, Home/End, → opens a
 * submenu, ← and Esc close it, Enter/Space run, Tab or a click elsewhere closes. Focus returns to
 * where it was.
 */
export function EditorMenu({ lines, label, x, y, onClose }: { lines: MenuLine[]; label: string; x: number; y: number; onClose: () => void }) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const outside = (e: PointerEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest('.live-menu')) close.current();
    };
    const blur = () => close.current();
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('blur', blur);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('blur', blur);
      if (before?.isConnected && (document.activeElement === document.body || document.activeElement?.closest('.live-menu'))) before.focus();
    };
  }, []);
  return createPortal(<MenuList lines={lines} label={label} x={x} y={y} autoFocus onClose={() => close.current()} />, document.body);
}

// ---------------------------------------------------------------------------------------------
// Inline rename of a list row.

/** Name field of a list row: Enter or leaving the field keeps the text, Esc cancels (`null`). */
export function RenameField({ value, label, onDone }: { value: string; label: string; onDone: (name: string | null) => void }) {
  const [text, setText] = useState(value);
  const done = useRef(false);
  const finish = (name: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(name);
  };
  return (
    <input
      className="live-list-input"
      aria-label={label}
      value={text}
      // Replaces the row's name button the user just asked to rename.
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(text);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          finish(null);
        }
      }}
      onBlur={() => finish(text)}
    />
  );
}

// ---------------------------------------------------------------------------------------------
// Row dragging of the layer and scene lists.

/**
 * Reordering a list by dragging a row's grip: `drop` is the row's index after the move while
 * dragging; `commit(from, to)` on release (display indexes).
 */
export function useRowDrag(listRef: RefObject<HTMLElement | null>, commit: (from: number, to: number) => void) {
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const live = useRef<{ from: number; to: number } | null>(null);
  const set = (v: { from: number; to: number } | null) => {
    live.current = v;
    setDrag(v);
  };
  const grip = (index: number) => ({
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture?.(e.pointerId);
      set({ from: index, to: index });
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      const d = live.current;
      const rows = listRef.current ? [...listRef.current.querySelectorAll<HTMLElement>(':scope > li')] : [];
      if (!d) return;
      let to = 0;
      rows.forEach((row, i) => {
        if (i === d.from) return;
        const r = row.getBoundingClientRect();
        if (e.clientY > r.top + r.height / 2) to++;
      });
      if (to !== d.to) set({ from: d.from, to });
    },
    onPointerUp: () => {
      const d = live.current;
      set(null);
      if (d && d.to !== d.from) commit(d.from, d.to);
    },
    onPointerCancel: () => set(null),
  });
  /** Class of a row while dragging: the dragged one, and where it will land. */
  const rowClass = (index: number): string => {
    if (!drag) return '';
    if (index === drag.from) return 'is-dragged';
    if (drag.to === drag.from) return '';
    if (index === drag.to) return drag.to < drag.from ? 'is-drop-before' : 'is-drop-after';
    return '';
  };
  return { grip, rowClass, dragging: drag !== null };
}

// ---------------------------------------------------------------------------------------------
// The overlay.

interface Drag {
  kind: 'move' | 'resize' | 'crop' | 'rotate';
  handle: ResizeHandle | null;
  itemId: string;
  sceneId: string;
  formatId: string;
  start: ItemLayout;
  /** Pointer at the press (canvas pixels). */
  from: Point;
  /** Handle position minus the press point: the grabbed handle follows the pointer exactly. */
  grab: Point;
  key: string;
  targets: SnapTargets | null;
  mirror: boolean;
  moved: boolean;
}

let dragSeq = 0;

const CURSORS = ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'] as const;

function cursorFor(handle: Handle, rotation: number): string {
  if (handle === 'rotate') return 'grab';
  const [dx, dy] = HANDLE_DIRS[handle];
  const deg = (Math.atan2(dy, dx) * 180) / Math.PI + rotation;
  return CURSORS[(((Math.round(deg / 45) % 4) + 4) % 4) as 0 | 1 | 2 | 3];
}

const points = (pts: readonly Point[]) => pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

export function CanvasEditor() {
  const t = useT();
  const store = useLiveStore();
  const show = useLive((s) => s.show);
  const editor = useLive((s) => s.editor);
  const ref = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<Size>({ w: 0, h: 0 });
  const [hover, setHover] = useState<string | null>(null);
  const [guides, setGuides] = useState<Guide[]>([]);
  const [cursor, setCursor] = useState('default');
  const [menu, setMenu] = useState<{ x: number; y: number; itemId: string } | null>(null);
  const drag = useRef<Drag | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setView((v) => (v.w === r.width && v.h === r.height ? v : { w: r.width, h: r.height }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useUndoKeys(store);

  const format = editedFormat(show, editor);
  const scene = editedScene(show);
  const base = format.base;
  const vp = fitViewport(base, view);
  const ready = view.w > 0 && view.h > 0;
  const selected = scene.items.find((i) => i.id === editor.selected) ?? null;
  const selLayout = selected ? layoutFor(selected, format, show.formats) : null;
  const selEditable = selected !== null && selLayout !== null && !selected.locked && isDrawn(selected, selLayout);

  const select = (id: string | null) => {
    if (store.getState().editor.selected !== id) patchEditor(store, { selected: id });
  };

  const toCanvas = (e: { clientX: number; clientY: number }): Point => {
    const r = ref.current?.getBoundingClientRect();
    return previewToCanvas({ x: e.clientX - (r?.left ?? 0), y: e.clientY - (r?.top ?? 0) }, vp);
  };

  /** The item under `p`: the selected one while it is there, else the topmost drawn one. */
  const itemAt = (p: Point, withLocked: boolean): SceneItem | null => {
    const under = (item: SceneItem) => {
      const l = layoutFor(item, format, show.formats);
      return isDrawn(item, l) && (withLocked || !item.locked) && containsPoint(boxOf(l, base), l.rotation, p);
    };
    if (selected && under(selected)) return selected;
    for (let i = scene.items.length - 1; i >= 0; i--) if (under(scene.items[i]!)) return scene.items[i]!;
    return null;
  };

  const handleAt = (p: Point): Handle | null => {
    if (!selEditable || !selLayout) return null;
    return hitHandle(boxOf(selLayout, base), selLayout.rotation, p, HIT / vp.scale, ROTATE_OFFSET / vp.scale);
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !ready) return;
    ref.current?.focus();
    setMenu(null);
    const p = toCanvas(e);
    const handle = handleAt(p);
    const item = handle ? selected : itemAt(p, false);
    if (!handle) select(item?.id ?? null);
    if (!item) return;
    const start = layoutFor(item, format, show.formats);
    const source = show.sources.find((x) => x.id === item.sourceId);
    let grab = { x: 0, y: 0 };
    if (handle && handle !== 'rotate') {
      const at = handlePoints(boxOf(start, base), start.rotation, 0)[handle];
      grab = { x: at.x - p.x, y: at.y - p.y };
    }
    drag.current = {
      kind: handle === 'rotate' ? 'rotate' : handle ? (e.altKey ? 'crop' : 'resize') : 'move',
      handle: handle && handle !== 'rotate' ? handle : null,
      itemId: item.id,
      sceneId: scene.id,
      formatId: format.id,
      start,
      from: p,
      grab,
      key: `drag:${++dragSeq}`,
      targets: editor.snap ? editorTargets(scene, format, show.formats, item.id, editor) : null,
      // As the window shows it: a camera mirrored in the operator's views (or on air too).
      mirror: source?.kind === 'camera' && (source.mirror || source.mirrorOutput === true),
      moved: false,
    };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!ready) return;
    const p = toCanvas(e);
    const d = drag.current;
    if (!d) {
      const handle = handleAt(p);
      if (handle && selLayout) {
        setCursor(cursorFor(handle, selLayout.rotation));
        return;
      }
      const item = itemAt(p, false);
      setHover(item?.id ?? null);
      setCursor(item ? 'move' : 'default');
      return;
    }
    if (!d.moved) {
      if (d.kind === 'move' && Math.hypot(p.x - d.from.x, p.y - d.from.y) * vp.scale < CLICK_SLOP) return;
      d.moved = true;
    }
    const snap = d.targets && !(e.metaKey || e.ctrlKey) ? { targets: d.targets, threshold: SNAP_PX / vp.scale } : null;
    const q = { x: p.x + d.grab.x, y: p.y + d.grab.y };
    let r: DragResult;
    switch (d.kind) {
      case 'move':
        r = moveLayout(d.start, { x: p.x - d.from.x, y: p.y - d.from.y }, base, snap);
        break;
      case 'resize':
        r = resizeLayout(d.start, d.handle!, q, base, { keepAspect: e.shiftKey, snap });
        break;
      case 'crop':
        r = { layout: cropLayout(d.start, d.handle!, q, base, d.mirror), guides: [] };
        break;
      case 'rotate':
        r = { layout: rotateLayout(d.start, d.from, p, base, { step: e.shiftKey ? ROTATE_STEP : null, snap: snap !== null }), guides: [] };
        break;
    }
    setGuides(r.guides);
    editScenes(store, (s) => setItemLayout(s, d.sceneId, d.itemId, d.formatId, r.layout), d.key);
  };

  const endDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    drag.current = null;
    setGuides([]);
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };

  const cancelDrag = () => {
    const d = drag.current;
    drag.current = null;
    setGuides([]);
    const s = store.getState();
    if (!d?.moved || s.editor.history.past.at(-1)?.key !== d.key) return;
    const r = revertEdit(s.show, s.editor.history);
    if (r) store.setState({ show: r.show, editor: { ...s.editor, history: r.history } });
  };

  const openMenu = (itemId: string, x: number, y: number) => {
    select(itemId);
    setMenu({ itemId, x, y });
  };

  const onContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!ready) return;
    const item = itemAt(toCanvas(e), true);
    if (item) openMenu(item.id, e.clientX, e.clientY);
    else setMenu(null);
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Escape') {
      if (drag.current) cancelDrag();
      else select(null);
      e.preventDefault();
      return;
    }
    if (!selected || e.metaKey || e.ctrlKey) return;
    if (isMenuKey(e)) {
      e.preventDefault();
      const r = ref.current?.getBoundingClientRect();
      const c = selLayout ? canvasToPreview({ x: (selLayout.x + selLayout.w / 2) * base.w, y: (selLayout.y + selLayout.h / 2) * base.h }, vp) : { x: 0, y: 0 };
      openMenu(selected.id, (r?.left ?? 0) + c.x, (r?.top ?? 0) + c.y);
      return;
    }
    const arrow = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[e.key];
    if (arrow && !e.altKey) {
      e.preventDefault();
      if (selected.locked) return;
      const step = e.shiftKey ? 10 : 1;
      const id = selected.id;
      editScenes(
        store,
        (s, ed) => {
          const f = editedFormat(s, ed);
          const sc = editedScene(s);
          const item = sc.items.find((i) => i.id === id);
          return item ? setItemLayout(s, sc.id, id, f.id, nudgeLayout(layoutFor(item, f, s.formats), arrow[0] * step, arrow[1] * step, f.base)) : s;
        },
        `nudge:${id}:${format.id}`,
        NUDGE_MERGE_MS,
      );
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      const id = selected.id;
      editScenes(store, (s) => removeItem(s, scene.id, id));
      select(null);
    }
  };

  const frame = rectToPreview({ x: 0, y: 0, w: base.w, h: base.h }, vp);
  const toView = (r: Rect) => rectToPreview(r, vp);
  const outline = (item: SceneItem) => {
    const l = layoutFor(item, format, show.formats);
    return points(cornersOf(boxOf(l, base), l.rotation).map((p) => canvasToPreview(p, vp)));
  };
  const zone = base.h > base.w && editor.platform ? PLATFORM_ZONES.find((z) => z.id === editor.platform) : undefined;
  const hovered = hover && hover !== editor.selected ? scene.items.find((i) => i.id === hover) : undefined;
  const menuItem = menu ? scene.items.find((i) => i.id === menu.itemId) : undefined;

  let handles: ReactNode = null;
  if (selEditable && selLayout) {
    const r = boxOf(selLayout, base);
    const pts = handlePoints(r, selLayout.rotation, ROTATE_OFFSET / vp.scale);
    const at = (h: Handle) => canvasToPreview(pts[h], vp);
    const topMid = canvasToPreview(handlePoints(r, selLayout.rotation, 0).n, vp);
    const rot = at('rotate');
    handles = (
      <g>
        <line className="live-editor-stem" x1={topMid.x} y1={topMid.y} x2={rot.x} y2={rot.y} />
        <circle className="live-editor-handle is-rotate" cx={rot.x} cy={rot.y} r={HANDLE / 2 + 1} />
        {(Object.keys(HANDLE_DIRS) as ResizeHandle[]).map((h) => {
          const p = at(h);
          return (
            <rect
              key={h}
              className="live-editor-handle"
              x={p.x - HANDLE / 2}
              y={p.y - HANDLE / 2}
              width={HANDLE}
              height={HANDLE}
              transform={selLayout.rotation ? `rotate(${selLayout.rotation} ${p.x} ${p.y})` : undefined}
            />
          );
        })}
      </g>
    );
  }

  return (
    <div
      ref={ref}
      className="live-editor"
      tabIndex={0}
      role="application"
      aria-label={t('live.editor.canvas')}
      style={{ cursor }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={() => {
        drag.current = null;
        setGuides([]);
      }}
      onPointerLeave={() => setHover(null)}
      onContextMenu={onContextMenu}
      onKeyDown={onKeyDown}
    >
      {ready ? (
        <svg className="live-editor-svg" width={view.w} height={view.h} aria-hidden="true">
          <rect className="live-editor-frame" x={frame.x} y={frame.y} width={frame.w} height={frame.h} />
          {zone ? (
            <path
              className="live-editor-zone"
              fillRule="evenodd"
              d={(() => {
                const inner = toView(insetRect(base, zone.covered));
                return `M${frame.x} ${frame.y}h${frame.w}v${frame.h}h${-frame.w}Z M${inner.x} ${inner.y}v${inner.h}h${inner.w}v${-inner.h}Z`;
              })()}
            />
          ) : null}
          {editor.safeAreas
            ? (['action', 'title'] as const).map((k) => {
                const r = toView(insetRect(base, SAFE_AREAS[k]));
                return <rect key={k} className={`live-editor-safe is-${k}`} x={r.x} y={r.y} width={r.w} height={r.h} />;
              })
            : null}
          {hovered ? <polygon className="live-editor-hover" points={outline(hovered)} /> : null}
          {selected ? <polygon className={selEditable ? 'live-editor-selection' : 'live-editor-selection is-inactive'} points={outline(selected)} /> : null}
          {handles}
          {guides.map((g, i) =>
            g.axis === 'x' ? (
              <line key={i} className={`live-editor-guide is-${g.kind}`} x1={frame.x + g.pos * vp.scale} x2={frame.x + g.pos * vp.scale} y1={frame.y} y2={frame.y + frame.h} />
            ) : (
              <line key={i} className={`live-editor-guide is-${g.kind}`} x1={frame.x} x2={frame.x + frame.w} y1={frame.y + g.pos * vp.scale} y2={frame.y + g.pos * vp.scale} />
            ),
          )}
        </svg>
      ) : null}
      <span className="sr-only" aria-live="polite">
        {selected ? t('live.editor.selected', { name: itemLabel(selected, show, t) }) : ''}
      </span>
      {menu && menuItem ? (
        <EditorMenu
          lines={itemMenu(store, menu.itemId, t, () => patchEditor(store, { renaming: menu.itemId }))}
          label={t('live.editor.menu', { name: itemLabel(menuItem, show, t) })}
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// The toolbar above the preview.

const TRANSFORM_BUTTONS: readonly [TransformAction, typeof Minimize][] = [
  ['fit', Minimize],
  ['fill', Maximize],
  ['stretch', StretchHorizontal],
  ['centre', Crosshair],
  ['rotateLeft', RotateCcw],
  ['rotateRight', RotateCw],
  ['reset', Scan],
];

export function EditorToolbar() {
  const t = useT();
  const store = useLiveStore();
  const show = useLive((s) => s.show);
  const editor = useLive((s) => s.editor);
  const format = editedFormat(show, editor);
  const scene = editedScene(show);
  const selected = scene.items.find((i) => i.id === editor.selected) ?? null;
  const editable = selected !== null && !selected.locked;
  const from = selected ? linkedFrom(selected, format, show.formats) : null;
  const portrait = format.base.h > format.base.w;

  return (
    <div className="live-editor-bar" role="group" aria-label={t('live.editor.toolbar')}>
      <div className="live-editor-formats" role="group" aria-label={t('live.editor.format')}>
        {show.formats.map((f) => {
          const label = formatName(f, show.formats);
          return (
            <button
              key={f.id}
              type="button"
              aria-pressed={f.id === format.id}
              title={t(f.active ? 'live.editor.formatOnAir' : 'live.editor.formatOff', { label, size: `${f.base.w}×${f.base.h}` })}
              onClick={() => patchEditor(store, { formatId: f.id })}
            >
              <span className={f.base.h > f.base.w ? 'live-editor-shape is-portrait' : f.base.h === f.base.w ? 'live-editor-shape is-square' : 'live-editor-shape'} aria-hidden="true" />
              {label}
              {f.active ? <span className="live-editor-dot" aria-hidden="true" /> : null}
            </button>
          );
        })}
      </div>
      <button type="button" className="live-editor-icon" aria-pressed={editor.snap} aria-label={t('live.editor.snap')} title={t('live.editor.snap')} onClick={() => patchEditor(store, { snap: !editor.snap })}>
        <Magnet size={16} />
      </button>
      <button
        type="button"
        className="live-editor-icon"
        aria-pressed={editor.safeAreas}
        aria-label={t('live.editor.safeAreas')}
        title={t('live.editor.safeAreas')}
        onClick={() => patchEditor(store, { safeAreas: !editor.safeAreas })}
      >
        <Frame size={16} />
      </button>
      {portrait ? (
        <select
          className="live-editor-select"
          aria-label={t('live.editor.platform')}
          title={t('live.editor.platform')}
          value={editor.platform ?? ''}
          onChange={(e) => patchEditor(store, { platform: e.target.value === 'tiktok' || e.target.value === 'shorts' ? e.target.value : null })}
        >
          <option value="">{t('live.editor.platform.none')}</option>
          {PLATFORM_ZONES.map((z) => (
            <option key={z.id} value={z.id}>
              {t(`live.editor.platform.${z.id}`)}
            </option>
          ))}
        </select>
      ) : null}
      <span className="live-editor-sep" aria-hidden="true" />
      {TRANSFORM_BUTTONS.map(([action, Icon]) => (
        <button
          key={action}
          type="button"
          className="live-editor-icon"
          disabled={!editable}
          aria-label={t(`live.editor.${action}`)}
          title={t(`live.editor.${action}`)}
          onClick={() => selected && transformItem(store, selected.id, action)}
        >
          <Icon size={16} />
        </button>
      ))}
      <span className="live-editor-sep" aria-hidden="true" />
      <button type="button" className="live-editor-icon" disabled={!canUndo(show, editor.history)} aria-label={t('live.editor.undo')} title={t('live.editor.undo')} onClick={() => stepHistory(store, 'undo')}>
        <Undo2 size={16} />
      </button>
      <button type="button" className="live-editor-icon" disabled={!canRedo(show, editor.history)} aria-label={t('live.editor.redo')} title={t('live.editor.redo')} onClick={() => stepHistory(store, 'redo')}>
        <Redo2 size={16} />
      </button>
      {from ? (
        <span className="live-editor-linked" title={t('live.editor.linkedHint', { format: formatName(from, show.formats) })}>
          <Link2 size={14} aria-hidden="true" />
          {t('live.editor.linked', { format: formatName(from, show.formats) })}
        </span>
      ) : null}
    </div>
  );
}
