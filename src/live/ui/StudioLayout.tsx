/**
 * Docks of the Live Studio window (1.0.0 package P, `docs/livestream/STUDIO.md` "Docks"): every
 * panel is a dock of dockview (the workspace's dock library, in the Live theme) that can be dragged
 * to another side, split, tabbed or floated, closed and opened again; the arrangement is saved for
 * the operator and restored at the next start, with built-in presets, "Reset" and "Lock docks".
 *
 * Dock bodies never unmount while the window is open: each renders once, through a portal, into an
 * element of its own (`hosts`), and that element is moved into the dock's panel when the dock is
 * open and into a hidden parking place when it is closed. Several bodies run things for the
 * broadcast (the engine in the preview, hotkeys, the mixer, cameras, the run sheet, polls), so
 * closing or moving a dock must never stop them, and a moved dock keeps its state.
 */
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  DockviewReact,
  type DockviewApi,
  type DockviewReadyEvent,
  type GetTabContextMenuItemsParams,
  type IDockviewHeaderActionsProps,
  type IDockviewPanel,
  type IDockviewPanelHeaderProps,
  type IDockviewPanelProps,
} from 'dockview-react';
import { Ellipsis, LayoutDashboard, Lock, LockOpen, Maximize2, Minimize2, PictureInPicture2, RotateCcw, X } from 'lucide-react';
import { addTexts, useT } from '../../app/i18n';
import { PLATFORM } from '../../app/platform';
import { DOCK_THEME, dndStrategyFor } from '../../app/windows/tabDrag';
import '../../theme/dockview.css';
import { syncAppearance } from '../appearance';
import { registerHotkeyAction } from '../hotkeys';
import {
  buildLayout,
  cleanLayout,
  DEFAULT_PRESET,
  DOCK_IDS,
  nearDock,
  PRESET_IDS,
  PRESETS,
  PROGRAM,
  readPrefs,
  treeBoxes,
  writePrefs,
  type DockId,
  type PresetId,
  type StudioAppearance,
  type StudioLayoutPrefs,
} from '../layout';
import { useLiveStore, type LiveStore } from '../store';
import { EditorMenu, type MenuLine } from './CanvasEditor';
import { DOCK_BODIES } from './docks';
import { setDockShown } from './dockState';
import { OnAirBadge } from './StatusPanel';
import './StudioLayout.css';

addTexts({
  de: {
    'live.dock.program': 'Vorschau und Programm',
    'live.dock.verses': 'Bibel',
    'live.dock.library': 'Bibliothek',
    'live.layout.title': 'Anordnung',
    'live.layout.open': 'Anordnung der Docks',
    'live.layout.presets': 'Anordnungen',
    'live.layout.preset.standard': 'Standard',
    'live.layout.preset.standard.hint': 'Wie in OBS: Szenen, Ebenen, Mixer und Steuerung unter dem Bild.',
    'live.layout.preset.teaching': 'Bibel und Lehre',
    'live.layout.preset.teaching.hint': 'Verse, Ablauf und Vortrag groß neben dem Bild.',
    'live.layout.preset.production': 'Produktion',
    'live.layout.preset.production.hint': 'Vorschau und Programm über die ganze Breite, alles darunter.',
    'live.layout.preset.compact': 'Kompakt',
    'live.layout.preset.compact.hint': 'Für kleine Bildschirme: das Bild und zwei Reitergruppen.',
    'live.layout.reset': 'Standard wiederherstellen',
    'live.layout.docks': 'Alle Docks',
    'live.layout.options': 'Optionen',
    'live.layout.lock': 'Docks sperren',
    'live.layout.lockHint': 'Docks lassen sich dann nicht verschieben, lösen oder schließen; die Größen bleiben veränderbar.',
    'live.layout.unlock': 'Docks entsperren',
    'live.layout.appearance': 'Darstellung',
    'live.layout.appearance.dark': 'Dunkles Studio',
    'live.layout.appearance.app': 'Wie die App',
    'live.layout.saved': 'Die Anordnung wird auf diesem Computer gespeichert.',
    'live.layout.dockMenu': 'Dock „{name}“',
    'live.layout.more': 'Mehr zu {name}',
    'live.layout.show': 'Zeigen',
    'live.layout.float': 'Lösen (schwebend)',
    'live.layout.dockAgain': 'Wieder andocken',
    'live.layout.maximize': 'Maximieren',
    'live.layout.restore': 'Wiederherstellen',
    'live.layout.close': 'Schließen',
    'live.layout.closeDock': '{name} schließen',
    'live.layout.moveTo': 'Verschieben zu',
    'live.layout.pos.center': 'Als Reiter dazu',
    'live.layout.pos.left': 'Links daneben',
    'live.layout.pos.right': 'Rechts daneben',
    'live.layout.pos.top': 'Darüber',
    'live.layout.pos.bottom': 'Darunter',
    'live.layout.hotkey.preset': 'Anordnung: {name}',
    'live.layout.hotkey.reset': 'Anordnung: Standard wiederherstellen',
    'live.layout.hotkey.lock': 'Docks sperren oder entsperren',
    'live.layout.said.opened': '{name} geöffnet',
    'live.layout.said.closed': '{name} geschlossen',
    'live.layout.said.maximized': '{name} maximiert',
    'live.layout.said.restored': '{name} wiederhergestellt',
    'live.layout.said.floated': '{name} schwebt',
    'live.layout.said.docked': '{name} angedockt',
  },
  en: {
    'live.dock.program': 'Preview and program',
    'live.dock.verses': 'Bible',
    'live.dock.library': 'Library',
    'live.layout.title': 'Layout',
    'live.layout.open': 'Dock layout',
    'live.layout.presets': 'Layouts',
    'live.layout.preset.standard': 'Standard',
    'live.layout.preset.standard.hint': 'As in OBS: scenes, layers, mixer and controls under the picture.',
    'live.layout.preset.teaching': 'Bible and teaching',
    'live.layout.preset.teaching.hint': 'Verses, run sheet and presenter large next to the picture.',
    'live.layout.preset.production': 'Production',
    'live.layout.preset.production.hint': 'Preview and program across the whole width, everything below.',
    'live.layout.preset.compact': 'Compact',
    'live.layout.preset.compact.hint': 'For small screens: the picture and two tab groups.',
    'live.layout.reset': 'Restore the standard layout',
    'live.layout.docks': 'Docks',
    'live.layout.options': 'Options',
    'live.layout.lock': 'Lock docks',
    'live.layout.lockHint': 'Docks cannot be moved, floated or closed then; their sizes can still change.',
    'live.layout.unlock': 'Unlock docks',
    'live.layout.appearance': 'Appearance',
    'live.layout.appearance.dark': 'Dark studio',
    'live.layout.appearance.app': 'Like the app',
    'live.layout.saved': 'The layout is saved on this computer.',
    'live.layout.dockMenu': 'Dock {name}',
    'live.layout.more': 'More for {name}',
    'live.layout.show': 'Show',
    'live.layout.float': 'Float',
    'live.layout.dockAgain': 'Dock again',
    'live.layout.maximize': 'Maximize',
    'live.layout.restore': 'Restore',
    'live.layout.close': 'Close',
    'live.layout.closeDock': 'Close {name}',
    'live.layout.moveTo': 'Move to',
    'live.layout.pos.center': 'As a tab',
    'live.layout.pos.left': 'Left of it',
    'live.layout.pos.right': 'Right of it',
    'live.layout.pos.top': 'Above',
    'live.layout.pos.bottom': 'Below',
    'live.layout.hotkey.preset': 'Layout: {name}',
    'live.layout.hotkey.reset': 'Layout: restore the standard',
    'live.layout.hotkey.lock': 'Lock or unlock docks',
    'live.layout.said.opened': '{name} opened',
    'live.layout.said.closed': '{name} closed',
    'live.layout.said.maximized': '{name} maximized',
    'live.layout.said.restored': '{name} restored',
    'live.layout.said.floated': '{name} floating',
    'live.layout.said.docked': '{name} docked',
  },
  pl: {
    'live.dock.program': 'Podgląd i program',
    'live.dock.verses': 'Biblia',
    'live.dock.library': 'Biblioteka',
    'live.layout.title': 'Układ',
    'live.layout.open': 'Układ doków',
    'live.layout.presets': 'Układy',
    'live.layout.preset.standard': 'Standardowy',
    'live.layout.preset.standard.hint': 'Jak w OBS: sceny, warstwy, mikser i sterowanie pod obrazem.',
    'live.layout.preset.teaching': 'Biblia i nauczanie',
    'live.layout.preset.teaching.hint': 'Wersety, plan i prezenter duże obok obrazu.',
    'live.layout.preset.production': 'Produkcja',
    'live.layout.preset.production.hint': 'Podgląd i program na całą szerokość, wszystko pod spodem.',
    'live.layout.preset.compact': 'Kompaktowy',
    'live.layout.preset.compact.hint': 'Na małe ekrany: obraz i dwie grupy kart.',
    'live.layout.reset': 'Przywróć układ standardowy',
    'live.layout.docks': 'Doki',
    'live.layout.options': 'Opcje',
    'live.layout.lock': 'Zablokuj doki',
    'live.layout.lockHint': 'Doków nie można wtedy przenosić, odpinać ani zamykać; rozmiary można zmieniać.',
    'live.layout.unlock': 'Odblokuj doki',
    'live.layout.appearance': 'Wygląd',
    'live.layout.appearance.dark': 'Ciemne studio',
    'live.layout.appearance.app': 'Jak aplikacja',
    'live.layout.saved': 'Układ jest zapisywany na tym komputerze.',
    'live.layout.dockMenu': 'Dok {name}',
    'live.layout.more': 'Więcej: {name}',
    'live.layout.show': 'Pokaż',
    'live.layout.float': 'Odepnij (pływający)',
    'live.layout.dockAgain': 'Przypnij z powrotem',
    'live.layout.maximize': 'Maksymalizuj',
    'live.layout.restore': 'Przywróć',
    'live.layout.close': 'Zamknij',
    'live.layout.closeDock': 'Zamknij: {name}',
    'live.layout.moveTo': 'Przenieś do',
    'live.layout.pos.center': 'Jako karta',
    'live.layout.pos.left': 'Po lewej',
    'live.layout.pos.right': 'Po prawej',
    'live.layout.pos.top': 'Powyżej',
    'live.layout.pos.bottom': 'Poniżej',
    'live.layout.hotkey.preset': 'Układ: {name}',
    'live.layout.hotkey.reset': 'Układ: przywróć standardowy',
    'live.layout.hotkey.lock': 'Zablokuj lub odblokuj doki',
    'live.layout.said.opened': 'Otwarto: {name}',
    'live.layout.said.closed': 'Zamknięto: {name}',
    'live.layout.said.maximized': 'Zmaksymalizowano: {name}',
    'live.layout.said.restored': 'Przywrócono: {name}',
    'live.layout.said.floated': 'Odpięto: {name}',
    'live.layout.said.docked': 'Przypięto: {name}',
  },
});

type T = (key: string, vars?: Record<string, string | number>) => string;
type Position = 'center' | 'left' | 'right' | 'top' | 'bottom';
const POSITIONS: readonly Position[] = ['center', 'left', 'right', 'top', 'bottom'];

export const dockTitle = (id: DockId, t: T): string => t(DOCK_BODIES[id].titleKey);

/** How long the docks fade in after a preset or a reset. */
const SWITCH_MS = 260;
/** Saving waits this long after the last change (a drag or a resize changes the layout many times). */
const SAVE_MS = 400;

// ---------------------------------------------------------------------------------------------
// The layout of one window, for its menus and the hotkey actions.

export interface LayoutController {
  open: () => ReadonlySet<DockId>;
  applyPreset: (id: PresetId) => void;
  setDockOpen: (id: DockId, open: boolean) => void;
  showDock: (id: DockId) => void;
  setLocked: (locked: boolean) => void;
  locked: () => boolean;
}

const controllers = new WeakMap<LiveStore, LayoutController>();

/** The layout of a Live Studio window, while it is shown. */
export function layoutControllerOf(store: LiveStore): LayoutController | null {
  return controllers.get(store) ?? null;
}

for (const [n, id] of PRESET_IDS.entries()) {
  registerHotkeyAction({
    id: `layout-${n + 1}`,
    group: 'other',
    label: (t) => t('live.layout.hotkey.preset', { name: t(`live.layout.preset.${id}`) }),
    run: ({ store }) => layoutControllerOf(store)?.applyPreset(id),
  });
}
registerHotkeyAction({ id: 'layout-reset', group: 'other', label: (t) => t('live.layout.hotkey.reset'), run: ({ store }) => layoutControllerOf(store)?.applyPreset(DEFAULT_PRESET) });
registerHotkeyAction({
  id: 'layout-lock',
  group: 'other',
  label: (t) => t('live.layout.hotkey.lock'),
  run: ({ store }) => {
    const c = layoutControllerOf(store);
    c?.setLocked(!c.locked());
  },
});

// ---------------------------------------------------------------------------------------------
// Panels, tabs and group actions of dockview.

interface HostContextValue {
  hosts: ReadonlyMap<DockId, HTMLElement>;
  park: (host: HTMLElement) => void;
  store: LiveStore;
  locked: boolean;
  menuFor: (id: DockId, x: number, y: number) => void;
}

const HostContext = createContext<HostContextValue | null>(null);

function useHostContext(): HostContextValue {
  const ctx = useContext(HostContext);
  if (!ctx) throw new Error('dock outside the studio layout');
  return ctx;
}

/** A dock's panel: holds the dock's element while the dock is open, and tells who sees it. */
function DockSlot(props: IDockviewPanelProps) {
  const { hosts, park, store } = useHostContext();
  const ref = useRef<HTMLDivElement>(null);
  const id = props.api.id as DockId;
  useLayoutEffect(() => {
    const host = hosts.get(id);
    const slot = ref.current;
    if (!host || !slot) return;
    slot.appendChild(host);
    return () => {
      if (host.parentElement === slot) park(host);
    };
  }, [hosts, park, id]);
  useEffect(() => {
    setDockShown(store, id, props.api.isVisible);
    const sub = props.api.onDidVisibilityChange((e) => setDockShown(store, id, e.isVisible));
    return () => {
      sub.dispose();
      setDockShown(store, id, false);
    };
  }, [props.api, store, id]);
  return <div ref={ref} className="live-slot" data-dock={id} />;
}

/** A dock's tab: its icon and name, and a close button (none for the program, none while locked). */
function DockTab(props: IDockviewPanelHeaderProps) {
  const t = useT();
  const { locked } = useHostContext();
  const id = props.api.id as DockId;
  const body = DOCK_BODIES[id];
  const Icon = body?.icon;
  const name = body ? dockTitle(id, t) : props.api.title ?? id;
  return (
    <div className="live-tab" data-dock={id} title={name}>
      {Icon && <Icon size={13} aria-hidden="true" className="live-tab-icon" />}
      <span className="live-tab-name">{name}</span>
      {id !== PROGRAM && !locked && (
        <button
          type="button"
          className="live-tab-close"
          tabIndex={-1}
          aria-label={t('live.layout.closeDock', { name })}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            props.api.close();
          }}
        >
          <X size={12} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

/** Buttons at the right of a group's tab strip: float/dock, maximize/restore, more. */
function GroupActions(props: IDockviewHeaderActionsProps) {
  const t = useT();
  const { locked, menuFor } = useHostContext();
  const [, bump] = useState(0);
  const panel = props.activePanel;
  useEffect(() => {
    const subs = [props.containerApi.onDidMaximizedGroupChange(() => bump((n) => n + 1)), props.group.api.onDidLocationChange(() => bump((n) => n + 1))];
    return () => subs.forEach((s) => s.dispose());
  }, [props.containerApi, props.group]);
  if (!panel || panel.id === PROGRAM) return null;
  const id = panel.id as DockId;
  const name = DOCK_BODIES[id] ? dockTitle(id, t) : panel.title ?? id;
  const floating = props.group.api.location.type === 'floating';
  const maximized = panel.api.isMaximized();
  return (
    <div className="live-group-actions">
      {!locked && (
        <button type="button" className="live-group-action" title={t(floating ? 'live.layout.dockAgain' : 'live.layout.float')} aria-label={t(floating ? 'live.layout.dockAgain' : 'live.layout.float')} onClick={() => toggleFloat(props.containerApi, panel)}>
          <PictureInPicture2 size={13} aria-hidden="true" />
        </button>
      )}
      {!floating && (
        <button
          type="button"
          className="live-group-action"
          aria-pressed={maximized}
          title={t(maximized ? 'live.layout.restore' : 'live.layout.maximize')}
          aria-label={t(maximized ? 'live.layout.restore' : 'live.layout.maximize')}
          onClick={() => (maximized ? props.containerApi.exitMaximizedGroup() : props.containerApi.maximizeGroup(panel))}
        >
          {maximized ? <Minimize2 size={13} aria-hidden="true" /> : <Maximize2 size={13} aria-hidden="true" />}
        </button>
      )}
      <button
        type="button"
        className="live-group-action"
        aria-haspopup="menu"
        title={t('live.layout.more', { name })}
        aria-label={t('live.layout.more', { name })}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          menuFor(id, r.right - 200, r.bottom + 4);
        }}
      >
        <Ellipsis size={13} aria-hidden="true" />
      </button>
    </div>
  );
}

/** Dock titles (tab labels, announcements) in the UI language. */
function retitle(api: DockviewApi, t: T): void {
  for (const p of api.panels) {
    if (!DOCK_BODIES[p.id as DockId]) continue;
    const title = dockTitle(p.id as DockId, t);
    if (p.title !== title) p.api.setTitle(title);
  }
}

/** Floats a docked panel near the middle of the window, or docks a floating one right of the program. */
function toggleFloat(api: DockviewApi, panel: IDockviewPanel): void {
  if (panel.group.api.location.type === 'floating') {
    const program = api.getPanel(PROGRAM);
    if (program) panel.api.moveTo({ group: program.group, position: 'right' });
    return;
  }
  if (api.hasMaximizedGroup()) api.exitMaximizedGroup();
  const width = Math.min(420, Math.max(280, Math.round(window.innerWidth * 0.3)));
  const height = Math.min(480, Math.max(240, Math.round(window.innerHeight * 0.45)));
  api.addFloatingGroup(panel, { x: Math.round((window.innerWidth - width) / 2), y: Math.round((window.innerHeight - height) / 3), width, height });
}

/** The workspace's dock theme with a gap between the groups (each group a card on the window). */
const LIVE_DOCK_THEME = { ...DOCK_THEME, name: 'socinus-live', gap: 4 };

const COMPONENTS: Record<string, (props: IDockviewPanelProps) => React.JSX.Element> = Object.fromEntries(DOCK_IDS.map((id) => [id, DockSlot]));

// ---------------------------------------------------------------------------------------------
// The layout popover.

function PresetSketch({ id }: { id: PresetId }) {
  return (
    <svg className="live-preset-sketch" viewBox="0 0 64 40" aria-hidden="true">
      {treeBoxes(PRESETS[id]).map((b, i) => (
        <rect key={i} x={b.x * 64 + 1} y={b.y * 40 + 1} width={Math.max(b.w * 64 - 2, 1)} height={Math.max(b.h * 40 - 2, 1)} rx={1.5} data-program={b.docks.includes(PROGRAM) || undefined} />
      ))}
    </svg>
  );
}

interface PopoverProps {
  anchor: HTMLElement | null;
  open: ReadonlySet<DockId>;
  prefs: StudioLayoutPrefs;
  onPreset: (id: PresetId) => void;
  onDock: (id: DockId, open: boolean) => void;
  onMore: (id: DockId, x: number, y: number) => void;
  onLock: (locked: boolean) => void;
  onAppearance: (a: StudioAppearance) => void;
  onClose: () => void;
}

function LayoutPopover({ anchor, open, prefs, onPreset, onDock, onMore, onLock, onAppearance, onClose }: PopoverProps) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('button, input')?.focus();
    const outside = (e: PointerEvent) => {
      if (!(e.target instanceof Node)) return;
      if (ref.current?.contains(e.target) || anchor?.contains(e.target) || (e.target instanceof Element && e.target.closest('.live-menu'))) return;
      close.current();
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [anchor]);
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    close.current();
    anchor?.focus();
  };
  return (
    <div ref={ref} className="live-layout-popover" role="dialog" aria-label={t('live.layout.open')} onKeyDown={onKeyDown}>
      <h3>{t('live.layout.presets')}</h3>
      <div className="live-presets">
        {PRESET_IDS.map((id) => (
          <button key={id} type="button" className="live-preset" onClick={() => onPreset(id)} title={t(`live.layout.preset.${id}.hint`)}>
            <PresetSketch id={id} />
            <span className="live-preset-name">{t(`live.layout.preset.${id}`)}</span>
            <span className="live-preset-hint">{t(`live.layout.preset.${id}.hint`)}</span>
          </button>
        ))}
      </div>
      <button type="button" className="live-layout-reset" onClick={() => onPreset(DEFAULT_PRESET)}>
        <RotateCcw size={13} aria-hidden="true" /> {t('live.layout.reset')}
      </button>
      <h3>{t('live.layout.docks')}</h3>
      <ul className="live-dock-list">
        {DOCK_IDS.filter((id) => id !== PROGRAM).map((id) => {
          const Icon = DOCK_BODIES[id].icon;
          const name = dockTitle(id, t);
          const isOpen = open.has(id);
          return (
            <li key={id}>
              <label className="live-check">
                <input type="checkbox" checked={isOpen} disabled={prefs.locked} onChange={(e) => onDock(id, e.target.checked)} />
                <Icon size={13} aria-hidden="true" />
                <span>{name}</span>
              </label>
              {isOpen && (
                <button
                  type="button"
                  className="live-dock-more"
                  aria-haspopup="menu"
                  aria-label={t('live.layout.more', { name })}
                  title={t('live.layout.more', { name })}
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    onMore(id, r.right + 4, r.top);
                  }}
                >
                  <Ellipsis size={13} aria-hidden="true" />
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <h3>{t('live.layout.options')}</h3>
      <label className="live-check" title={t('live.layout.lockHint')}>
        <input type="checkbox" checked={prefs.locked} onChange={(e) => onLock(e.target.checked)} />
        <span>{t('live.layout.lock')}</span>
      </label>
      <div className="live-layout-appearance" role="radiogroup" aria-label={t('live.layout.appearance')}>
        <span className="live-layout-label">{t('live.layout.appearance')}</span>
        {(['dark', 'app'] as const).map((a) => (
          <label key={a} className="live-check">
            <input type="radio" name="live-appearance" checked={prefs.appearance === a} onChange={() => onAppearance(a)} />
            <span>{t(`live.layout.appearance.${a}`)}</span>
          </label>
        ))}
      </div>
      <p className="live-note">{t('live.layout.saved')}</p>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// The window's layout.

function makeHost(id: DockId): HTMLElement {
  const el = document.createElement('div');
  const kind = DOCK_BODIES[id].kind;
  el.className = `live-pane live-pane-${id} ${kind === 'side' ? 'live-side' : kind === 'dock' ? 'live-dock' : 'live-pane-program'}`;
  el.dataset.dock = id;
  return el;
}

export function StudioLayout() {
  const t = useT();
  const store = useLiveStore();
  const [hosts] = useState(() => new Map(DOCK_IDS.map((id) => [id, makeHost(id)] as const)));
  const [prefs, setPrefs] = useState<StudioLayoutPrefs>(() => readPrefs());
  const [open, setOpen] = useState<ReadonlySet<DockId>>(() => new Set());
  const [menu, setMenu] = useState<{ lines: MenuLine[]; label: string; x: number; y: number } | null>(null);
  const [popover, setPopover] = useState(false);
  const [switching, setSwitching] = useState(false);
  const parking = useRef<HTMLDivElement>(null);
  const layoutButton = useRef<HTMLButtonElement>(null);
  const apiRef = useRef<DockviewApi | null>(null);
  const tRef = useRef(t);
  tRef.current = t;
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;

  // Bodies start parked; a slot that mounted first already holds its own.
  useLayoutEffect(() => {
    for (const host of hosts.values()) if (!host.parentElement) parking.current?.appendChild(host);
  }, [hosts]);

  const [park] = useState(() => (host: HTMLElement) => parking.current?.appendChild(host));

  const save = useRef<{ timer: number | null; flush: () => void }>({ timer: null, flush: () => undefined });
  useEffect(() => {
    const s = save.current;
    s.flush = () => {
      if (s.timer !== null) {
        clearTimeout(s.timer);
        s.timer = null;
      }
      const api = apiRef.current;
      if (api && api.getPanel(PROGRAM)) setPrefs(writePrefs({ layout: api.toJSON(), known: [...DOCK_IDS] }));
    };
    // A change not saved yet is saved when the window closes.
    const flush = () => {
      if (s.timer !== null) s.flush();
    };
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, []);
  const scheduleSave = () => {
    const s = save.current;
    if (s.timer !== null) clearTimeout(s.timer);
    s.timer = window.setTimeout(() => s.flush(), SAVE_MS);
  };

  const refreshOpen = (api: DockviewApi) => setOpen(new Set(api.panels.map((p) => p.id).filter((id): id is DockId => (DOCK_IDS as readonly string[]).includes(id))));

  /** The program's group: locked against tabs, without a tab strip; titles in the current language. */
  const settle = (api: DockviewApi) => {
    const program = api.getPanel(PROGRAM);
    if (program) {
      program.group.locked = true;
      program.group.model.header.hidden = true;
    }
    retitle(api, tRef.current);
    refreshOpen(api);
  };

  const load = (api: DockviewApi, id: PresetId) => {
    api.fromJSON(buildLayout(PRESETS[id], (d) => dockTitle(d, tRef.current)));
  };

  const addDock = (api: DockviewApi, id: DockId) => {
    const near = nearDock(id, new Set(api.panels.map((p) => p.id)));
    api.addPanel({
      id,
      component: id,
      title: dockTitle(id, tRef.current),
      position: near ? { referencePanel: near, direction: 'within' } : { referencePanel: PROGRAM, direction: 'right' },
    });
  };

  const disposers = useRef<(() => void)[]>([]);
  const onReady = (event: DockviewReadyEvent) => {
    disposers.current.forEach((d) => d());
    const api = event.api;
    apiRef.current = api;
    const saved = readPrefs();
    let restored = false;
    if (saved.layout) {
      // Cleaning is part of the attempt: a stale or damaged stored value (an older dockview, a
      // hand-edited store) must not take the Live Studio down on every open (QA2 Live #1).
      try {
        const cleaned = cleanLayout(saved.layout, saved.known);
        if (cleaned) {
          api.fromJSON(cleaned.layout);
          for (const id of cleaned.added) addDock(api, id);
          restored = api.getPanel(PROGRAM) !== undefined;
        }
      } catch {
        restored = false;
      }
    }
    if (!restored) {
      load(api, DEFAULT_PRESET);
      // A layout that could not be restored is forgotten (the lock and the appearance stay).
      if (saved.layout) setPrefs(writePrefs({ layout: null, known: null }));
    }
    settle(api);
    const subs = [
      api.onDidLayoutChange(() => scheduleSave()),
      api.onDidAddPanel(() => refreshOpen(api)),
      api.onDidRemovePanel(() => refreshOpen(api)),
    ];
    const controller: LayoutController = {
      open: () => new Set(api.panels.map((p) => p.id as DockId)),
      applyPreset: (id) => applyPreset(id),
      setDockOpen: (id, on) => setDockOpen(id, on),
      showDock: (id) => showDock(id),
      setLocked: (locked) => setLocked(locked),
      locked: () => prefsRef.current.locked,
    };
    controllers.set(store, controller);
    disposers.current = [
      () => subs.forEach((s) => s.dispose()),
      () => {
        if (controllers.get(store) === controller) controllers.delete(store);
      },
    ];
  };
  useEffect(() => () => disposers.current.forEach((d) => d()), []);

  // Titles follow the UI language.
  useEffect(() => {
    if (apiRef.current) retitle(apiRef.current, t);
  }, [t]);

  const applyPreset = (id: PresetId) => {
    const api = apiRef.current;
    if (!api) return;
    load(api, id);
    settle(api);
    save.current.flush();
    setSwitching(true);
    window.setTimeout(() => setSwitching(false), SWITCH_MS);
  };

  const setDockOpen = (id: DockId, on: boolean) => {
    const api = apiRef.current;
    if (!api || id === PROGRAM) return;
    const panel = api.getPanel(id);
    if (on && !panel) addDock(api, id);
    else if (!on && panel) panel.api.close();
  };

  /** Brings a dock to the front (opening it if closed) and moves the focus into it. */
  const showDock = (id: DockId) => {
    const api = apiRef.current;
    if (!api) return;
    if (!api.getPanel(id)) addDock(api, id);
    const panel = api.getPanel(id);
    if (!panel) return;
    panel.api.setActive();
    const host = hosts.get(id);
    window.requestAnimationFrame(() => host?.querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex="0"]')?.focus());
  };

  const setLocked = (locked: boolean) => setPrefs(writePrefs({ locked }));
  const setAppearance = (appearance: StudioAppearance) => {
    setPrefs(writePrefs({ appearance }));
    syncAppearance(true);
  };

  const menuFor = (id: DockId, x: number, y: number) => {
    const api = apiRef.current;
    const panel = api?.getPanel(id);
    if (!api || !panel) return;
    const tr = tRef.current;
    const locked = prefsRef.current.locked;
    const floating = panel.group.api.location.type === 'floating';
    const maximized = panel.api.isMaximized();
    const others = api.panels.filter((p) => p.id !== id && DOCK_BODIES[p.id as DockId]);
    const lines: MenuLine[] = [
      { id: 'show', label: tr('live.layout.show'), run: () => showDock(id) },
      {
        id: 'move',
        label: tr('live.layout.moveTo'),
        disabled: locked || others.length === 0,
        children: others.map((o) => ({
          id: `move-${o.id}`,
          label: dockTitle(o.id as DockId, tr),
          children: POSITIONS.filter((p) => !(o.id === PROGRAM && p === 'center')).map((p) => ({
            id: `move-${o.id}-${p}`,
            label: tr(`live.layout.pos.${p}`),
            run: () => panel.api.moveTo({ group: o.group, position: p }),
          })),
        })),
      },
      { id: 'float', label: tr(floating ? 'live.layout.dockAgain' : 'live.layout.float'), disabled: locked, run: () => toggleFloat(api, panel) },
      ...(floating ? [] : [{ id: 'maximize', label: tr(maximized ? 'live.layout.restore' : 'live.layout.maximize'), run: () => (maximized ? api.exitMaximizedGroup() : api.maximizeGroup(panel)) }]),
      null,
      { id: 'close', label: tr('live.layout.close'), disabled: locked, run: () => panel.api.close() },
    ];
    setMenu({ lines, label: tr('live.layout.dockMenu', { name: dockTitle(id, tr) }), x, y });
  };

  // Stable for the docks' context and dockview's options (a change re-renders every tab and dock).
  const menuForRef = useRef(menuFor);
  menuForRef.current = menuFor;
  const [stableMenuFor] = useState(() => (id: DockId, x: number, y: number) => menuForRef.current(id, x, y));
  const [tabMenu] = useState(() => ({ panel, event }: GetTabContextMenuItemsParams) => {
    if (panel.id !== PROGRAM && DOCK_BODIES[panel.id as DockId]) menuForRef.current(panel.id as DockId, event.clientX, event.clientY);
    return [];
  });

  /** Shift+F10 or the context-menu key on a focused tab opens its menu (keyboard users). */
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!((e.key === 'F10' && e.shiftKey) || e.key === 'ContextMenu')) return;
    const tab = e.target instanceof Element ? e.target.closest('.dv-tab') : null;
    const id = tab?.querySelector<HTMLElement>('.live-tab')?.dataset.dock;
    if (!tab || !id || id === PROGRAM || !DOCK_BODIES[id as DockId]) return;
    e.preventDefault();
    e.stopPropagation();
    const r = tab.getBoundingClientRect();
    menuFor(id as DockId, r.left, r.bottom + 2);
  };

  /** Locked docks: the tab strip's Delete/Backspace (close a tab) does nothing either. */
  const onKeyDownCapture = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!prefsRef.current.locked || (e.key !== 'Delete' && e.key !== 'Backspace')) return;
    if (!(e.target instanceof Element) || !e.target.classList.contains('dv-tab')) return;
    e.preventDefault();
    e.stopPropagation();
  };

  const messages = useMemo(() => ({
    panelOpened: (name: string) => t('live.layout.said.opened', { name }),
    panelClosed: (name: string) => t('live.layout.said.closed', { name }),
    groupMaximized: (name: string) => t('live.layout.said.maximized', { name }),
    groupRestored: (name: string) => t('live.layout.said.restored', { name }),
    groupFloated: (name: string) => t('live.layout.said.floated', { name }),
    groupDocked: (name: string) => t('live.layout.said.docked', { name }),
    closeTab: (name: string) => t('live.layout.closeDock', { name }),
    closeTabPlain: () => t('live.layout.close'),
  }), [t]);

  const ctx = useMemo<HostContextValue>(() => ({ hosts, park, store, locked: prefs.locked, menuFor: stableMenuFor }), [hosts, park, store, prefs.locked, stableMenuFor]);
  // Made once: the panels follow the store themselves and never re-render with the layout.
  const bodies = useMemo(
    () =>
      DOCK_IDS.map((id) => {
        const { Body } = DOCK_BODIES[id];
        return createPortal(<Body />, hosts.get(id)!, id);
      }),
    [hosts],
  );

  return (
    <HostContext value={ctx}>
      {/* `live-studio`: the window's root, as before the docks (release flows find the store from it). */}
      <div className="live-studio live-layout" data-locked={prefs.locked || undefined}>
        <header className="live-topbar">
          <OnAirBadge />
          <span className="live-topbar-title">{t('live.title')}</span>
          <span className="live-topbar-space" />
          <button
            type="button"
            className="live-topbar-button"
            aria-pressed={prefs.locked}
            title={t(prefs.locked ? 'live.layout.unlock' : 'live.layout.lock')}
            aria-label={t(prefs.locked ? 'live.layout.unlock' : 'live.layout.lock')}
            onClick={() => setLocked(!prefs.locked)}
          >
            {prefs.locked ? <Lock size={14} aria-hidden="true" /> : <LockOpen size={14} aria-hidden="true" />}
          </button>
          <button ref={layoutButton} type="button" className="live-topbar-button live-topbar-layout" aria-haspopup="dialog" aria-expanded={popover} onClick={() => setPopover((v) => !v)}>
            <LayoutDashboard size={14} aria-hidden="true" />
            <span>{t('live.layout.title')}</span>
          </button>
          {popover && (
            <LayoutPopover
              anchor={layoutButton.current}
              open={open}
              prefs={prefs}
              onPreset={(id) => {
                applyPreset(id);
                setPopover(false);
                layoutButton.current?.focus();
              }}
              onDock={setDockOpen}
              onMore={stableMenuFor}
              onLock={setLocked}
              onAppearance={setAppearance}
              onClose={() => setPopover(false)}
            />
          )}
        </header>
        <div className="live-docks" data-switching={switching || undefined} onKeyDown={onKeyDown} onKeyDownCapture={onKeyDownCapture}>
          <DockviewReact
            className="dockview-theme-light sozzini-dock live-dockview"
            theme={LIVE_DOCK_THEME}
            hideBorders
            dndStrategy={dndStrategyFor(PLATFORM)}
            components={COMPONENTS}
            defaultTabComponent={DockTab}
            rightHeaderActionsComponent={GroupActions}
            defaultRenderer="always"
            disableDnd={prefs.locked}
            floatingGroupBounds="boundedWithinViewport"
            messages={messages}
            getTabContextMenuItems={tabMenu}
            onReady={onReady}
          />
        </div>
        <div ref={parking} className="live-parking" />
        {bodies}
        {menu && <EditorMenu lines={menu.lines} label={menu.label} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />}
      </div>
    </HostContext>
  );
}
