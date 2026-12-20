/**
 * Hotkeys of the Live Studio (1.0.0 package L, docs/livestream/STUDIO.md "Hotkeys"), like OBS:
 * every program action can have up to two keys (scenes, transition and cut, studio mode, panic,
 * stream and recording, muting mixer channels, the run sheet and the verse box).
 *
 * - **Map**: bindings `{ action, key, global }`, keys in the global-shortcut format of the quick
 *   lookup ("Super+Shift+KeyP", "PageDown"; `src/quick/hotkey.ts`). Saved in this window's
 *   `localStorage` (app-wide, not per show: scene and channel actions go by position, "Scene 3").
 * - **In the window**: keys work while the Live Studio has the focus. In a text field only keys with
 *   ⌘ or Ctrl do (they type nothing); bare and Alt/⌥ keys type there. Space and Enter do not while
 *   a button has the focus; a key a list or the canvas editor took (arrows, Delete) does nothing more.
 * - **System-wide**: a binding marked global is registered with the OS (`live::hotkeys` in Rust)
 *   and works while another app is in front. It needs ⌘/Win, Ctrl or Alt. If the OS refuses it,
 *   the key still works in the window and the panel says why.
 * - **Conflicts**: a key belongs to one action (binding it elsewhere moves it, and the panel says
 *   from where); keys the window or the system needs (Tab, copy/paste/undo, close, quit, the app
 *   menu's shortcuts on macOS) cannot be bound; keys lists and the canvas also use are allowed with
 *   a warning.
 *
 * Other packages add actions with `registerHotkeyAction` (S8: the presenter and its clicker keys).
 */
import { useStore } from 'zustand';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { addTexts } from '../app/i18n';
import { allEntries, keysFor } from '../app/menu/model';
import { PLATFORM, type Platform } from '../app/platform';
import { listenHere, liveHotkeysApi, LIVE_HOTKEY, type LiveGlobalAnswer } from '../ipc/api';
import { formatShortcut, shortcutFromEvent } from '../quick/hotkey';
import { audioOffersOf } from './audio/inputs';
import { mixOf } from './audio/model';
import { patchChannel, shownChannels, withMix } from './audio/plan';
import { endBroadcast, goLive, readyDestinations } from './broadcast';
import { contentControllerOf } from './content/run';
import { liveErrorText } from './errors';
import { canStartRecording, pauseRecording, startRecording, stopRecording } from './record';
import { editedScene } from './scene/edit';
import { bibleLayersOf } from './sources/bible';
import { studioOf } from './scene/model';
import type { LiveState, LiveStore, Speech } from './store';
import { panic, selectScene, setStudioMode, transitionToProgram } from './studio';

addTexts({
  de: {
    'live.hotkeys.group.program': 'Programm',
    'live.hotkeys.group.scenes': 'Szenen',
    'live.hotkeys.group.output': 'Sendung und Aufnahme',
    'live.hotkeys.group.audio': 'Ton',
    'live.hotkeys.group.run': 'Ablauf und Verse',
    'live.hotkeys.group.other': 'Weitere',
    'live.hotkeys.a.transition': 'Übergang (Vorschau ins Programm)',
    'live.hotkeys.a.cut': 'Schnitt (Vorschau ins Programm)',
    'live.hotkeys.a.studio-mode': 'Studiomodus ein/aus',
    'live.hotkeys.a.panic': 'Notfall: sichere Szene',
    'live.hotkeys.a.scene-next': 'Nächste Szene',
    'live.hotkeys.a.scene-prev': 'Vorherige Szene',
    'live.hotkeys.a.scene': 'Szene {n}',
    'live.hotkeys.a.stream-start': 'Sendung starten',
    'live.hotkeys.a.stream-stop': 'Sendung beenden',
    'live.hotkeys.a.record-start': 'Aufnahme starten',
    'live.hotkeys.a.record-stop': 'Aufnahme beenden',
    'live.hotkeys.a.record-pause': 'Aufnahme anhalten/fortsetzen',
    'live.hotkeys.a.mute': 'Kanal {n} stumm/an',
    'live.hotkeys.a.run-next': 'Ablauf: weiter',
    'live.hotkeys.a.run-prev': 'Ablauf: zurück',
    'live.hotkeys.a.run-take': 'Ablauf: nächsten Eintrag senden',
    'live.hotkeys.a.run-clear': 'Ablauf: Einblendungen ausblenden',
    'live.hotkeys.a.verse-show': 'Vers ein-/ausblenden',
    'live.hotkeys.a.verse-next': 'Nächster Vers',
    'live.hotkeys.a.verse-prev': 'Vorheriger Vers',
    'live.hotkeys.reserved.tab': 'Tab wechselt den Fokus im Fenster.',
    'live.hotkeys.reserved.edit': 'Diese Tasten braucht das Bearbeiten (Kopieren, Einfügen, Rückgängig …).',
    'live.hotkeys.reserved.window': 'Diese Tasten braucht das Fenster (Schließen, Beenden, Ausblenden …).',
    'live.hotkeys.reserved.menu': 'Diese Tasten gehören zum Menü der App.',
    'live.hotkeys.reserved.escape': 'Esc bricht ab und kann nicht belegt werden.',
    'live.hotkeys.shared': 'Auch Listen und die Arbeitsfläche nutzen diese Taste: Sie wirkt nur, wenn keine davon den Fokus hat.',
    'live.hotkeys.global.no-modifier': 'Systemweit nur mit ⌘/Strg oder Alt/⌥.',
    'live.hotkeys.global.in-use': 'Ein anderes Programm nutzt diese Tasten systemweit; sie wirken nur im Live-Studio.',
    'live.hotkeys.global.reserved': 'Das System nutzt diese Tasten; sie wirken nur im Live-Studio.',
    'live.hotkeys.global.quick': 'Das ist die Taste der Schnellsuche; sie wirkt nur im Live-Studio.',
    'live.hotkeys.global.off': 'Systemweite Tasten sind in diesem Modus aus.',
    'live.hotkeys.global.other': 'Systemweit nicht möglich ({problem}); wirkt nur im Live-Studio.',
  },
  en: {
    'live.hotkeys.group.program': 'Program',
    'live.hotkeys.group.scenes': 'Scenes',
    'live.hotkeys.group.output': 'Stream and recording',
    'live.hotkeys.group.audio': 'Sound',
    'live.hotkeys.group.run': 'Run sheet and verses',
    'live.hotkeys.group.other': 'More',
    'live.hotkeys.a.transition': 'Transition (preview to program)',
    'live.hotkeys.a.cut': 'Cut (preview to program)',
    'live.hotkeys.a.studio-mode': 'Studio mode on/off',
    'live.hotkeys.a.panic': 'Panic: safe scene',
    'live.hotkeys.a.scene-next': 'Next scene',
    'live.hotkeys.a.scene-prev': 'Previous scene',
    'live.hotkeys.a.scene': 'Scene {n}',
    'live.hotkeys.a.stream-start': 'Start the stream',
    'live.hotkeys.a.stream-stop': 'End the stream',
    'live.hotkeys.a.record-start': 'Start recording',
    'live.hotkeys.a.record-stop': 'Stop recording',
    'live.hotkeys.a.record-pause': 'Pause/resume recording',
    'live.hotkeys.a.mute': 'Mute/unmute channel {n}',
    'live.hotkeys.a.run-next': 'Run sheet: next',
    'live.hotkeys.a.run-prev': 'Run sheet: back',
    'live.hotkeys.a.run-take': 'Run sheet: take the next entry',
    'live.hotkeys.a.run-clear': 'Run sheet: clear overlays',
    'live.hotkeys.a.verse-show': 'Show/hide the verse',
    'live.hotkeys.a.verse-next': 'Next verse',
    'live.hotkeys.a.verse-prev': 'Previous verse',
    'live.hotkeys.reserved.tab': 'Tab moves the focus in the window.',
    'live.hotkeys.reserved.edit': 'Editing needs these keys (copy, paste, undo …).',
    'live.hotkeys.reserved.window': 'The window needs these keys (close, quit, hide …).',
    'live.hotkeys.reserved.menu': 'These keys belong to the app menu.',
    'live.hotkeys.reserved.escape': 'Esc cancels and cannot be bound.',
    'live.hotkeys.shared': 'Lists and the canvas use this key too: it works only while none of them has the focus.',
    'live.hotkeys.global.no-modifier': 'System-wide only with ⌘/Ctrl or Alt/⌥.',
    'live.hotkeys.global.in-use': 'Another program uses these keys system-wide; they work in the Live Studio only.',
    'live.hotkeys.global.reserved': 'The system uses these keys; they work in the Live Studio only.',
    'live.hotkeys.global.quick': 'This is the quick lookup’s key; it works in the Live Studio only.',
    'live.hotkeys.global.off': 'System-wide keys are off in this mode.',
    'live.hotkeys.global.other': 'Not possible system-wide ({problem}); works in the Live Studio only.',
  },
  pl: {
    'live.hotkeys.group.program': 'Program',
    'live.hotkeys.group.scenes': 'Sceny',
    'live.hotkeys.group.output': 'Transmisja i nagrywanie',
    'live.hotkeys.group.audio': 'Dźwięk',
    'live.hotkeys.group.run': 'Plan i wersety',
    'live.hotkeys.group.other': 'Inne',
    'live.hotkeys.a.transition': 'Przejście (podgląd do programu)',
    'live.hotkeys.a.cut': 'Cięcie (podgląd do programu)',
    'live.hotkeys.a.studio-mode': 'Tryb studia wł./wył.',
    'live.hotkeys.a.panic': 'Awaria: bezpieczna scena',
    'live.hotkeys.a.scene-next': 'Następna scena',
    'live.hotkeys.a.scene-prev': 'Poprzednia scena',
    'live.hotkeys.a.scene': 'Scena {n}',
    'live.hotkeys.a.stream-start': 'Rozpocznij transmisję',
    'live.hotkeys.a.stream-stop': 'Zakończ transmisję',
    'live.hotkeys.a.record-start': 'Rozpocznij nagrywanie',
    'live.hotkeys.a.record-stop': 'Zakończ nagrywanie',
    'live.hotkeys.a.record-pause': 'Wstrzymaj/wznów nagrywanie',
    'live.hotkeys.a.mute': 'Wycisz/włącz kanał {n}',
    'live.hotkeys.a.run-next': 'Plan: dalej',
    'live.hotkeys.a.run-prev': 'Plan: wstecz',
    'live.hotkeys.a.run-take': 'Plan: nadaj następną pozycję',
    'live.hotkeys.a.run-clear': 'Plan: ukryj nakładki',
    'live.hotkeys.a.verse-show': 'Pokaż/ukryj werset',
    'live.hotkeys.a.verse-next': 'Następny werset',
    'live.hotkeys.a.verse-prev': 'Poprzedni werset',
    'live.hotkeys.reserved.tab': 'Tab przenosi fokus w oknie.',
    'live.hotkeys.reserved.edit': 'Tych klawiszy potrzebuje edycja (kopiuj, wklej, cofnij …).',
    'live.hotkeys.reserved.window': 'Tych klawiszy potrzebuje okno (zamknij, zakończ, ukryj …).',
    'live.hotkeys.reserved.menu': 'Te klawisze należą do menu aplikacji.',
    'live.hotkeys.reserved.escape': 'Esc anuluje i nie można go przypisać.',
    'live.hotkeys.shared': 'Listy i obszar roboczy też używają tego klawisza: działa tylko, gdy żadne z nich nie ma fokusu.',
    'live.hotkeys.global.no-modifier': 'W całym systemie tylko z ⌘/Ctrl lub Alt/⌥.',
    'live.hotkeys.global.in-use': 'Inny program używa tych klawiszy w całym systemie; działają tylko w studiu na żywo.',
    'live.hotkeys.global.reserved': 'System używa tych klawiszy; działają tylko w studiu na żywo.',
    'live.hotkeys.global.quick': 'To klawisz szybkiego wyszukiwania; działa tylko w studiu na żywo.',
    'live.hotkeys.global.off': 'Klawisze ogólnosystemowe są w tym trybie wyłączone.',
    'live.hotkeys.global.other': 'Niemożliwe w całym systemie ({problem}); działa tylko w studiu na żywo.',
  },
});

type T = (key: string, vars?: Record<string, string | number>) => string;

// ---------------------------------------------------------------------------------------------
// Actions.

export type HotkeyGroup = 'program' | 'scenes' | 'output' | 'audio' | 'run' | 'other';
export const HOTKEY_GROUPS: readonly HotkeyGroup[] = ['program', 'scenes', 'output', 'audio', 'run', 'other'];

/** What an action runs with. */
export interface HotkeyContext {
  store: LiveStore;
  speech: Speech;
}

export interface HotkeyAction {
  /** `[a-z0-9-]`, 1–40 characters (Rust checks the same for global hotkeys). */
  id: string;
  group: HotkeyGroup;
  /** Its name in the hotkey list (the panel adds the scene or channel a numbered one acts on now). */
  label: (t: T) => string;
  run: (ctx: HotkeyContext) => unknown;
}

/** Scene keys "Scene 1" … "Scene 9" and mute keys for the first eight mixer channels. */
export const SCENE_KEYS = 9;
export const MUTE_KEYS = 8;

const ACTION_ID = /^[a-z0-9-]{1,40}$/;
const actions = new Map<string, HotkeyAction>();
const actionListeners = new Set<() => void>();
let actionVersion = 0;

/** Adds an action to every Live Studio's hotkey list; returns its remover. */
export function registerHotkeyAction(action: HotkeyAction): () => void {
  if (!ACTION_ID.test(action.id)) throw new Error(`[live] hotkey action id: ${action.id}`);
  actions.set(action.id, action);
  actionVersion += 1;
  actionListeners.forEach((l) => l());
  return () => {
    if (actions.get(action.id) !== action) return;
    actions.delete(action.id);
    actionVersion += 1;
    actionListeners.forEach((l) => l());
  };
}

/** Every registered action, in registration order. */
export function hotkeyActions(): HotkeyAction[] {
  return [...actions.values()];
}

export function hotkeyAction(id: string): HotkeyAction | null {
  return actions.get(id) ?? null;
}

/** For `useSyncExternalStore`: the action list changes when a package registers one. */
export function subscribeHotkeyActions(listener: () => void): () => void {
  actionListeners.add(listener);
  return () => void actionListeners.delete(listener);
}
export const hotkeyActionsVersion = (): number => actionVersion;

/** The scene `delta` places away from the one the editor works on (preview in studio mode). */
function sceneStep(store: LiveStore, delta: 1 | -1): void {
  const show = store.getState().show;
  const at = show.scenes.findIndex((s) => s.id === editedScene(show).id);
  const next = show.scenes[at + delta];
  if (next) selectScene(store, next.id);
}

/** Going live is possible now (the Go live button's condition). */
export function canGoLive(s: LiveState): boolean {
  return (s.phase === 'off' || (s.phase === 'recording' && s.recording?.step === 'on')) && readyDestinations(s).length > 0;
}

/** The mixer channel at `n` (1-based), as the mixer lists them. */
function channelAt(store: LiveStore, n: number) {
  const show = store.getState().show;
  return shownChannels(mixOf(show), show.sources, audioOffersOf(store).ids())[n - 1]?.channel ?? null;
}

function builtIn(): HotkeyAction[] {
  const fixed = (id: string, group: HotkeyGroup, run: HotkeyAction['run']): HotkeyAction => ({ id, group, run, label: (t) => t(`live.hotkeys.a.${id}`) });
  const out: HotkeyAction[] = [
    fixed('transition', 'program', ({ store }) => transitionToProgram(store)),
    fixed('cut', 'program', ({ store }) => transitionToProgram(store, { ...studioOf(store.getState().show).transition, kind: 'cut' })),
    fixed('studio-mode', 'program', ({ store }) => setStudioMode(store, !studioOf(store.getState().show).on)),
    fixed('panic', 'program', ({ store }) => panic(store)),
    fixed('scene-next', 'scenes', ({ store }) => sceneStep(store, 1)),
    fixed('scene-prev', 'scenes', ({ store }) => sceneStep(store, -1)),
  ];
  for (let n = 1; n <= SCENE_KEYS; n++) {
    out.push({
      id: `scene-${n}`,
      group: 'scenes',
      label: (t) => t('live.hotkeys.a.scene', { n }),
      run: ({ store }) => {
        const scene = store.getState().show.scenes[n - 1];
        if (scene) selectScene(store, scene.id);
      },
    });
  }
  out.push(
    fixed('stream-start', 'output', ({ store, speech }) => (canGoLive(store.getState()) ? goLive(store, speech) : undefined)),
    fixed('stream-stop', 'output', ({ store, speech }) => (store.getState().phase === 'live' ? endBroadcast(store, speech, null) : undefined)),
    fixed('record-start', 'output', ({ store, speech }) => (canStartRecording(store.getState()) ? startRecording(store, speech) : undefined)),
    fixed('record-stop', 'output', ({ store, speech }) => stopRecording(store, speech)),
    fixed('record-pause', 'output', ({ store, speech }) => {
      const r = store.getState().recording;
      if (r?.step !== 'on' || r.status?.state === 'waiting') return;
      return pauseRecording(store, speech, r.status?.state !== 'paused');
    }),
  );
  for (let n = 1; n <= MUTE_KEYS; n++) {
    out.push({
      id: `mute-${n}`,
      group: 'audio',
      label: (t) => t('live.hotkeys.a.mute', { n }),
      run: ({ store }) => {
        const channel = channelAt(store, n);
        if (!channel) return;
        store.setState((s) => {
          const show = withMix(s.show, (mix) => patchChannel(mix, channel, { muted: !channel.muted }));
          return show === s.show ? s : { show };
        });
      },
    });
  }
  out.push(
    fixed('run-next', 'run', ({ store }) => contentControllerOf(store)?.next()),
    fixed('run-prev', 'run', ({ store }) => contentControllerOf(store)?.prev()),
    fixed('run-take', 'run', ({ store }) => contentControllerOf(store)?.takeNext()),
    fixed('run-clear', 'run', ({ store }) => contentControllerOf(store)?.clear()),
    // The verse box (package E): its passage on and off air, verse by verse.
    fixed('verse-show', 'run', ({ store }) => {
      const layers = bibleLayersOf(store);
      if (layers) layers.setShown(!layers.state.getState().shown);
    }),
    fixed('verse-next', 'run', ({ store }) => bibleLayersOf(store)?.verseStep(1)),
    fixed('verse-prev', 'run', ({ store }) => bibleLayersOf(store)?.verseStep(-1)),
  );
  return out;
}

for (const a of builtIn()) actions.set(a.id, a);

/** Runs an action; a failure goes to the message line. False when the action is unknown. */
export function runHotkeyAction(id: string, ctx: HotkeyContext): boolean {
  const action = actions.get(id);
  if (!action) return false;
  const fail = (e: unknown) => ctx.store.setState({ message: liveErrorText(e, ctx.speech.t) });
  try {
    const r = action.run(ctx);
    if (r instanceof Promise) r.catch(fail);
  } catch (e) {
    fail(e);
  }
  return true;
}

// ---------------------------------------------------------------------------------------------
// Keys.

/** One key of an action; `global`: registered system-wide too. */
export interface Binding {
  action: string;
  key: string;
  global: boolean;
}

export interface HotkeyMap {
  bindings: Binding[];
}

/** Keys per action (a main key and an alternative, e.g. a clicker's). */
export const MAX_KEYS_PER_ACTION = 2;
export const MAX_BINDINGS = 120;
/** Rust registers at most this many system-wide (`live::hotkeys::MAX_GLOBAL`). */
export const MAX_GLOBAL = 32;

const MODIFIERS = ['Super', 'Control', 'Alt', 'Shift'] as const;
const KEY_CODE =
  /^(Key[A-Z]|Digit\d|Numpad\d|F([1-9]|1\d|20)|Space|Enter|Tab|Backspace|Delete|Escape|Home|End|PageUp|PageDown|Insert|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Backquote|Backslash|BracketLeft|BracketRight|Comma|Equal|Minus|Period|Quote|Semicolon|Slash)$/;

/** The key in its one written form (modifiers ⌘ Ctrl Alt Shift in that order), or null. */
export function normalKey(key: string): string | null {
  if (typeof key !== 'string' || key.length === 0 || key.length > 64) return null;
  const parts = key.split('+');
  const code = parts.pop()!;
  if (!KEY_CODE.test(code)) return null;
  const mods = new Set<string>();
  for (const p of parts) {
    if (!(MODIFIERS as readonly string[]).includes(p) || mods.has(p)) return null;
    mods.add(p);
  }
  return [...MODIFIERS.filter((m) => mods.has(m)), code].join('+');
}

/** With ⌘/Win, Ctrl or Alt (Shift alone does not count). */
export function hasRealModifier(key: string): boolean {
  return /(^|\+)(Super|Control|Alt)\+/.test(key);
}

/** The key as the user reads it: "⌘⇧P" on the Mac, "Ctrl+Shift+P" elsewhere. */
export function keyLabel(key: string, platform: Platform = PLATFORM): string {
  return formatShortcut(key, platform === 'macos');
}

/** The key for `aria-keyshortcuts` ("Meta+Shift+P"). */
export function ariaKeys(key: string): string {
  return key
    .split('+')
    .map((p) => (p === 'Super' ? 'Meta' : /^Key[A-Z]$/.test(p) ? p.slice(3) : /^Digit\d$/.test(p) ? p.slice(5) : p))
    .join('+');
}

/** ⌘ on the Mac, Ctrl elsewhere. */
const modKey = (platform: Platform) => (platform === 'macos' ? 'Super' : 'Control');

/** The keys a fresh studio starts with: the panic key of package I and a clicker's page keys. */
export function defaultMap(platform: Platform = PLATFORM): HotkeyMap {
  return {
    bindings: [
      { action: 'panic', key: `${modKey(platform)}+Shift+KeyP`, global: false },
      { action: 'run-next', key: 'PageDown', global: false },
      { action: 'run-prev', key: 'PageUp', global: false },
      // Presentation clickers (S8): B and "." blank (`content/presenter.ts`).
      { action: 'presenter-blank', key: 'KeyB', global: false },
      { action: 'presenter-blank', key: 'Period', global: false },
    ],
  };
}

/** Converts a menu key ("mod+shift+n", "mod+,") to the key format here. */
function menuKey(keys: string, platform: Platform): string | null {
  const parts = keys.split('+');
  const raw = keys.endsWith('+') ? '+' : parts.pop()!;
  const mods = new Set(keys.endsWith('+') ? parts.filter(Boolean) : parts);
  const named: Record<string, string> = {
    ',': 'Comma', '.': 'Period', '-': 'Minus', '=': 'Equal', '/': 'Slash', '\\': 'Backslash', '[': 'BracketLeft', ']': 'BracketRight',
    ';': 'Semicolon', "'": 'Quote', '`': 'Backquote', arrowleft: 'ArrowLeft', arrowright: 'ArrowRight', arrowup: 'ArrowUp', arrowdown: 'ArrowDown',
    tab: 'Tab', enter: 'Enter', escape: 'Escape', backspace: 'Backspace', delete: 'Delete', space: 'Space', home: 'Home', end: 'End',
  };
  const code = /^[a-z]$/.test(raw) ? `Key${raw.toUpperCase()}` : /^\d$/.test(raw) ? `Digit${raw}` : /^f\d+$/.test(raw) ? raw.toUpperCase() : named[raw];
  if (!code) return null;
  const out: string[] = [];
  if (mods.has('mod')) out.push(modKey(platform));
  if (mods.has('ctrl')) out.push('Control');
  return normalKey([...out, ...(mods.has('alt') ? ['Alt'] : []), ...(mods.has('shift') ? ['Shift'] : []), code].join('+'));
}

/** Keys the macOS app menu takes before the window sees them (the menu bar stays while the Live Studio has the focus). */
let menuKeys: Set<string> | null = null;
function menuKeySet(): Set<string> {
  if (!menuKeys) {
    menuKeys = new Set();
    for (const { node } of allEntries('mac')) {
      const k = keysFor(node.keys, 'mac');
      const key = k ? menuKey(k, 'macos') : null;
      if (key) menuKeys.add(key);
    }
  }
  return menuKeys;
}

export type ReservedWhy = 'tab' | 'escape' | 'edit' | 'window' | 'menu';

/** Why a key cannot be bound in this window, or null. */
export function reservedWhy(key: string, platform: Platform = PLATFORM): ReservedWhy | null {
  if (key === 'Tab' || key === 'Shift+Tab') return 'tab';
  if (key === 'Escape') return 'escape';
  const m = modKey(platform);
  const edit = ['KeyC', 'KeyV', 'KeyX', 'KeyA', 'KeyZ'].map((c) => `${m}+${c}`);
  edit.push(`${m}+Shift+KeyZ`);
  if (platform !== 'macos') edit.push('Control+KeyY');
  if (edit.includes(key)) return 'edit';
  const win = platform === 'macos' ? ['Super+KeyW', 'Super+KeyQ', 'Super+KeyM', 'Super+KeyH', 'Super+Alt+KeyH', 'Super+Tab', 'Super+Alt+Escape'] : ['Control+KeyW', 'Alt+F4', 'Alt+Space', 'Alt+Tab'];
  if (win.includes(key)) return 'window';
  if (platform === 'macos' && menuKeySet().has(key)) return 'menu';
  return null;
}

/** Bare keys that lists, buttons and the canvas editor use as well (allowed, with a warning). */
const SHARED = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Enter', 'Delete', 'Backspace', 'F2', 'Home', 'End', 'Shift+ArrowUp', 'Shift+ArrowDown', 'Shift+ArrowLeft', 'Shift+ArrowRight']);

export function sharedKey(key: string): boolean {
  return SHARED.has(key);
}

/**
 * A map from storage or an older version, made valid: known key forms only, no reserved keys, one
 * action per key (the first wins), at most two keys per action, global only with a real modifier
 * and at most `MAX_GLOBAL` of them. Unknown action ids stay (a package may register them later).
 */
export function cleanMap(raw: unknown, platform: Platform = PLATFORM): HotkeyMap {
  const list = raw && typeof raw === 'object' && Array.isArray((raw as { bindings?: unknown }).bindings) ? (raw as { bindings: unknown[] }).bindings : [];
  const out: Binding[] = [];
  const keys = new Set<string>();
  const perAction = new Map<string, number>();
  let globals = 0;
  for (const b of list) {
    if (out.length >= MAX_BINDINGS) break;
    if (!b || typeof b !== 'object') continue;
    const { action, key, global } = b as Record<string, unknown>;
    if (typeof action !== 'string' || !ACTION_ID.test(action) || typeof key !== 'string') continue;
    const k = normalKey(key);
    if (!k || keys.has(k) || reservedWhy(k, platform)) continue;
    if ((perAction.get(action) ?? 0) >= MAX_KEYS_PER_ACTION) continue;
    const g = global === true && hasRealModifier(k) && globals < MAX_GLOBAL;
    if (g) globals += 1;
    keys.add(k);
    perAction.set(action, (perAction.get(action) ?? 0) + 1);
    out.push({ action, key: k, global: g });
  }
  return { bindings: out };
}

export type AssignResult =
  | { ok: true; map: HotkeyMap; movedFrom: string | null }
  | { ok: false; why: ReservedWhy | 'full' | 'invalid' };

/**
 * Binds `key` to `action` (as its `slot`-th key, 0 or 1; a slot past its keys adds one). A key bound
 * to another action moves here (`movedFrom` names that action); a reserved key is refused.
 */
export function assignKey(map: HotkeyMap, action: string, slot: number, key: string, platform: Platform = PLATFORM): AssignResult {
  const k = normalKey(key);
  if (!k || !ACTION_ID.test(action)) return { ok: false, why: 'invalid' };
  const why = reservedWhy(k, platform);
  if (why) return { ok: false, why };
  const holder = map.bindings.find((b) => b.key === k);
  if (holder && holder.action === action) return { ok: true, map, movedFrom: null };
  const rest = map.bindings.filter((b) => b.key !== k);
  const own = rest.filter((b) => b.action === action);
  const old = own[slot];
  const global = !!old?.global && hasRealModifier(k);
  let bindings: Binding[];
  if (old) bindings = rest.map((b) => (b === old ? { action, key: k, global } : b));
  else if (own.length < MAX_KEYS_PER_ACTION) bindings = [...rest, { action, key: k, global: false }];
  else return { ok: false, why: 'full' };
  if (bindings.length > MAX_BINDINGS) return { ok: false, why: 'full' };
  return { ok: true, map: { bindings }, movedFrom: holder ? holder.action : null };
}

/** Removes a key. */
export function removeKey(map: HotkeyMap, key: string): HotkeyMap {
  const bindings = map.bindings.filter((b) => b.key !== key);
  return bindings.length === map.bindings.length ? map : { bindings };
}

/** Marks a key system-wide or not; refused (unchanged) without a real modifier or past `MAX_GLOBAL`. */
export function setGlobal(map: HotkeyMap, key: string, global: boolean): HotkeyMap {
  const b = map.bindings.find((x) => x.key === key);
  if (!b || b.global === global) return map;
  if (global && (!hasRealModifier(key) || map.bindings.filter((x) => x.global).length >= MAX_GLOBAL)) return map;
  return { bindings: map.bindings.map((x) => (x === b ? { ...x, global } : x)) };
}

/** The keys of an action in order. */
export function keysOf(map: HotkeyMap, action: string): Binding[] {
  return map.bindings.filter((b) => b.action === action);
}

/** Text key for a problem Rust reported about a global binding. */
export function globalProblemText(problem: string, t: T): string {
  if (problem === 'no-modifier') return t('live.hotkeys.global.no-modifier');
  if (problem === 'in-use') return t('live.hotkeys.global.in-use');
  if (problem === 'reserved:quick-lookup') return t('live.hotkeys.global.quick');
  if (problem.startsWith('reserved:')) return t('live.hotkeys.global.reserved');
  if (problem === 'off') return t('live.hotkeys.global.off');
  return t('live.hotkeys.global.other', { problem });
}

// ---------------------------------------------------------------------------------------------
// When a key press is a hotkey.

type KeyEventLike = Pick<KeyboardEvent, 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'repeat' | 'isComposing' | 'defaultPrevented' | 'target'>;

/** A text field, a select or an editable element (they need bare keys for typing). */
function editable(el: EventTarget | null): boolean {
  if (!(el instanceof Element)) return false;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  if (el instanceof HTMLInputElement) return !['button', 'checkbox', 'radio', 'range', 'color', 'submit', 'reset', 'file', 'image'].includes(el.type);
  return (el as HTMLElement).isContentEditable;
}

/** A control that acts on Space and Enter itself. */
function pressable(el: EventTarget | null): boolean {
  if (!(el instanceof Element)) return false;
  return !!el.closest('button, a[href], input, select, textarea, summary, [role="button"], [role="menuitem"], [role="option"], [role="tab"], [role="checkbox"], [role="switch"]');
}

/**
 * The key of a press that may run a hotkey, or null: no repeats, nothing a control already took;
 * Space and Enter not on a control. In a text field only ⌘ or Ctrl keys count: bare keys type, and
 * Alt/⌥ (or AltGr = Ctrl+Alt) keys type characters on many layouts (⌥L is "@" on a German Mac).
 */
export function hotkeyOfEvent(e: KeyEventLike): string | null {
  if (e.repeat || e.isComposing || e.defaultPrevented) return null;
  const key = shortcutFromEvent(e);
  if (!key) return null;
  if (editable(e.target) && !(e.metaKey || (e.ctrlKey && !e.altKey))) return null;
  if (!hasRealModifier(key) && (key === 'Space' || key === 'Enter') && pressable(e.target)) return null;
  return key;
}

// ---------------------------------------------------------------------------------------------
// The window's hotkeys at run time.

export const STORAGE_KEY = 'sozzini.live.hotkeys';

export interface HotkeysState {
  map: HotkeyMap;
  /** Rust's answer per global key (by key). */
  global: Record<string, LiveGlobalAnswer>;
  /** The hotkey editor is recording a key: no hotkey runs meanwhile. */
  capturing: boolean;
}

export interface HotkeyDeps {
  storage: Pick<Storage, 'getItem' | 'setItem'> | null;
  setGlobal: (bindings: { action: string; key: string }[]) => Promise<LiveGlobalAnswer[]>;
  listenGlobal: (handler: (action: string) => void) => Promise<() => void>;
  target: Pick<Window, 'addEventListener' | 'removeEventListener'>;
  platform: Platform;
  /** A modal dialog of the page is open (hotkeys rest then). */
  modalOpen: () => boolean;
}

export function browserHotkeyDeps(): HotkeyDeps {
  return {
    storage: typeof localStorage === 'undefined' ? null : localStorage,
    setGlobal: (bindings) => liveHotkeysApi.set(bindings),
    listenGlobal: (handler) => listenHere<string>(LIVE_HOTKEY, (e) => typeof e.payload === 'string' && handler(e.payload)),
    target: window,
    platform: PLATFORM,
    modalOpen: () => document.querySelector('[aria-modal="true"]') !== null,
  };
}

const states = new WeakMap<LiveStore, StoreApi<HotkeysState>>();

/** The hotkey state of a Live Studio window (made on first use). */
export function hotkeysOf(store: LiveStore, platform: Platform = PLATFORM): StoreApi<HotkeysState> {
  let s = states.get(store);
  if (!s) {
    s = createStore<HotkeysState>()(() => ({ map: defaultMap(platform), global: {}, capturing: false }));
    states.set(store, s);
  }
  return s;
}

/** The first key of an action in this window (for buttons that show their key), or null. */
export function useHotkey(store: LiveStore, action: string): string | null {
  return useStore(hotkeysOf(store), (s) => s.map.bindings.find((b) => b.action === action)?.key ?? null);
}

/** Saves a changed map and registers its global keys anew. */
export function setHotkeyMap(store: LiveStore, map: HotkeyMap): void {
  hotkeysOf(store).setState({ map });
}

export interface HotkeyRunner {
  dispose: () => void;
}

/** Two runs of one action this close together (the window's key and its global echo) count once. */
const ECHO_MS = 150;

/**
 * Starts the hotkeys of a Live Studio window: loads the map, keeps it saved, registers the global
 * keys with Rust and runs actions for key presses in the window and for global hotkeys.
 */
export function startHotkeys(store: LiveStore, speech: { readonly current: Speech }, deps: HotkeyDeps = browserHotkeyDeps()): HotkeyRunner {
  const state = hotkeysOf(store, deps.platform);
  let disposed = false;
  let raw: unknown = null;
  try {
    raw = JSON.parse(deps.storage?.getItem(STORAGE_KEY) ?? 'null');
  } catch {
    raw = null;
  }
  state.setState({ map: raw ? cleanMap(raw, deps.platform) : defaultMap(deps.platform), global: {} });

  const lastRun = new Map<string, number>();
  const run = (action: string) => {
    const now = performance.now();
    if (now - (lastRun.get(action) ?? -Infinity) < ECHO_MS) return;
    lastRun.set(action, now);
    runHotkeyAction(action, { store, speech: speech.current });
  };
  const resting = () => disposed || state.getState().capturing || deps.modalOpen();

  /** Global keys Rust registered: the window leaves them to Rust's event. */
  const registered = (key: string) => state.getState().global[key]?.registered === true;

  const onKey = (e: KeyboardEvent) => {
    if (resting()) return;
    const key = hotkeyOfEvent(e);
    if (!key) return;
    const b = state.getState().map.bindings.find((x) => x.key === key);
    if (!b || !actions.has(b.action)) return;
    e.preventDefault();
    if (b.global && registered(key)) return;
    run(b.action);
  };
  deps.target.addEventListener('keydown', onKey as EventListener);

  let offGlobal: (() => void) | null = null;
  void Promise.resolve()
    .then(() =>
      deps.listenGlobal((action) => {
        if (resting()) return;
        // Only an action that still has a registered global key (not a late event of an old set).
        if (state.getState().map.bindings.some((b) => b.action === action && b.global && registered(b.key))) run(action);
      }),
    )
    .then(
      (off) => (disposed ? off() : (offGlobal = off)),
      () => undefined,
    );

  /** Registers the global keys of the map (one request at a time, the newest wins). */
  let sent = '';
  let busy = false;
  let again = false;
  const register = async () => {
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    try {
      do {
        again = false;
        const list = state.getState().map.bindings.filter((b) => b.global).map((b) => ({ action: b.action, key: b.key }));
        const sig = JSON.stringify(list);
        if (sig === sent) continue;
        sent = sig;
        try {
          const answers = await deps.setGlobal(list);
          if (disposed) return;
          state.setState({ global: Object.fromEntries(answers.map((a) => [a.key, a])) });
        } catch (e) {
          sent = '';
          if (!disposed) store.setState({ message: liveErrorText(e, speech.current.t) });
        }
      } while (again && !disposed);
    } finally {
      busy = false;
    }
  };
  // A window that had global keys before (a reload) registers them again; none: nothing to send.
  if (state.getState().map.bindings.some((b) => b.global)) void register();
  else sent = '[]';

  const unsubscribe = state.subscribe((s, prev) => {
    if (s.map === prev.map) return;
    try {
      deps.storage?.setItem(STORAGE_KEY, JSON.stringify(s.map));
    } catch {
      // A full storage keeps the map for this window only.
    }
    void register();
  });

  return {
    dispose() {
      disposed = true;
      unsubscribe();
      deps.target.removeEventListener('keydown', onKey as EventListener);
      offGlobal?.();
    },
  };
}
