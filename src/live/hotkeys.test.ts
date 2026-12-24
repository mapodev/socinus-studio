// @vitest-environment happy-dom
/**
 * Hotkeys of the Live Studio (package L, `hotkeys.ts`): key forms, defaults, reserved keys and
 * conflicts, the saved map, when a key press is a hotkey (text fields, buttons, repeats), the
 * actions they run, and the runner with its global keys.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveGlobalAnswer, LiveSettings } from '../ipc/api';

const content = vi.hoisted(() => ({ calls: [] as string[], on: true }));
vi.mock('./content/run', async (original) => ({
  ...(await original<typeof import('./content/run')>()),
  contentControllerOf: () =>
    content.on
      ? { next: () => content.calls.push('next'), prev: () => content.calls.push('prev'), takeNext: () => content.calls.push('take'), clear: () => content.calls.push('clear') }
      : null,
}));

const verses = vi.hoisted(() => ({ calls: [] as string[], shown: false }));
vi.mock('./sources/bible', async (original) => ({
  ...(await original<typeof import('./sources/bible')>()),
  bibleLayersOf: () => ({
    state: { getState: () => ({ shown: verses.shown }) },
    setShown: (on: boolean) => verses.calls.push(on ? 'show' : 'hide'),
    verseStep: async (d: number) => verses.calls.push(d > 0 ? 'next' : 'prev'),
  }),
}));

const {
  assignKey,
  ariaKeys,
  cleanMap,
  defaultMap,
  hasRealModifier,
  hotkeyAction,
  hotkeyActions,
  hotkeyOfEvent,
  hotkeysOf,
  keyLabel,
  MAX_GLOBAL,
  normalKey,
  registerHotkeyAction,
  removeKey,
  reservedWhy,
  runHotkeyAction,
  setGlobal,
  setHotkeyMap,
  startHotkeys,
  STORAGE_KEY,
} = await import('./hotkeys');
const { canGoLive } = await import('./broadcast');
const { createLiveStore } = await import('./store');
const { addScene } = await import('./scene/edit');
const { studioOf } = await import('./scene/model');
const { newToneChannel } = await import('./audio/model');
const { mixOf } = await import('./audio/model');
const { setStudioMode } = await import('./studio');

const settings: LiveSettings = {
  config: { destinations: [], video: '720p30' },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
};
const speech = { t: (k: string) => k, uiLang: 'en' as const };

/** A store with scenes a, b, c (a on program) and two tone channels. */
function liveStore() {
  const store = createLiveStore(settings);
  let show = store.getState().show;
  show = { ...show, scenes: [{ ...show.scenes[0]!, id: 'a' }], programSceneId: 'a' };
  show = addScene(addScene(show, 'B', 'b'), 'C', 'c');
  show = { ...show, audio: { ...mixOf(show), channels: [newToneChannel('t1'), newToneChannel('t2')] } };
  store.setState({ show });
  return store;
}

const ev = (code: string, mods: Partial<Record<'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey', boolean>> = {}, target: EventTarget | null = document.body, extra: Partial<KeyboardEvent> = {}) => ({
  code,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  repeat: false,
  isComposing: false,
  defaultPrevented: false,
  target,
  ...mods,
  ...extra,
});

beforeEach(() => {
  content.calls = [];
  content.on = true;
});
afterEach(() => {
  document.body.innerHTML = '';
});

describe('keys', () => {
  it('writes a key in one form and knows real modifiers', () => {
    expect(normalKey('Shift+Super+KeyP')).toBe('Super+Shift+KeyP');
    expect(normalKey('Alt+Control+Digit1')).toBe('Control+Alt+Digit1');
    expect(normalKey('PageDown')).toBe('PageDown');
    for (const bad of ['', 'Ctrl+KeyP', 'Shift+Shift+KeyP', 'Super+', 'KeyP+Shift', 'Super+Nonsense', 'a'.repeat(70)]) expect(normalKey(bad), bad).toBeNull();
    expect(hasRealModifier('Shift+KeyT')).toBe(false);
    expect(hasRealModifier('Alt+KeyT') && hasRealModifier('Control+Shift+F5') && hasRealModifier('Super+Digit1')).toBe(true);
    expect(keyLabel('Super+Shift+KeyP', 'macos')).toBe('⇧⌘P');
    expect(keyLabel('Control+Shift+KeyP', 'windows')).toBe('Ctrl+Shift+P');
    expect(ariaKeys('Super+Shift+KeyP')).toBe('Meta+Shift+P');
    expect(ariaKeys('Control+Digit2')).toBe('Control+2');
  });

  it('starts with the panic key and a clicker’s keys (page keys, B and "." to blank), none of them reserved', () => {
    for (const platform of ['macos', 'windows', 'linux'] as const) {
      const map = defaultMap(platform);
      expect(map.bindings.find((b) => b.action === 'panic')?.key).toBe(platform === 'macos' ? 'Super+Shift+KeyP' : 'Control+Shift+KeyP');
      expect(map.bindings.map((b) => b.action)).toEqual(['panic', 'run-next', 'run-prev', 'presenter-blank', 'presenter-blank']);
      expect(map.bindings.filter((b) => b.action === 'presenter-blank').map((b) => b.key)).toEqual(['KeyB', 'Period']);
      // Clicker keys act only while the Live Studio has the focus: bare keys never go system-wide.
      for (const b of map.bindings.slice(1)) {
        expect(b.global).toBe(false);
        expect(cleanMap({ bindings: [{ ...b, global: true }] }, platform).bindings[0]!.global).toBe(false);
      }
      for (const b of map.bindings) expect(reservedWhy(b.key, platform), b.key).toBeNull();
      expect(cleanMap(map, platform)).toEqual(map);
    }
  });

  it('keeps keys the window, editing, the system and the app menu need', () => {
    expect(reservedWhy('Tab', 'macos')).toBe('tab');
    expect(reservedWhy('Shift+Tab', 'windows')).toBe('tab');
    expect(reservedWhy('Escape', 'linux')).toBe('escape');
    expect(reservedWhy('Super+KeyC', 'macos')).toBe('edit');
    expect(reservedWhy('Super+Shift+KeyZ', 'macos')).toBe('edit');
    expect(reservedWhy('Control+KeyV', 'windows')).toBe('edit');
    expect(reservedWhy('Control+KeyY', 'linux')).toBe('edit');
    expect(reservedWhy('Super+KeyW', 'macos')).toBe('window');
    expect(reservedWhy('Super+KeyQ', 'macos')).toBe('window');
    expect(reservedWhy('Alt+F4', 'windows')).toBe('window');
    // The macOS app menu takes its keys before the window sees them.
    expect(reservedWhy('Super+KeyN', 'macos')).toBe('menu');
    expect(reservedWhy('Super+Comma', 'macos')).toBe('menu');
    expect(reservedWhy('Super+Shift+KeyF', 'macos')).toBe('menu');
    expect(reservedWhy('Super+Digit1', 'macos')).toBe('menu');
    // Free: on other systems the Live Studio has no menu bar; ⌘⇧P is not in the menu.
    expect(reservedWhy('Control+KeyN', 'windows')).toBeNull();
    expect(reservedWhy('Super+Shift+KeyP', 'macos')).toBeNull();
    expect(reservedWhy('Control+Digit1', 'macos')).toBeNull();
    expect(reservedWhy('KeyC', 'macos')).toBeNull();
  });
});

describe('the map', () => {
  it('binds, moves a key from another action and refuses reserved keys and a third key', () => {
    let map = defaultMap('windows');
    let r = assignKey(map, 'scene-1', 0, 'Digit1', 'windows');
    expect(r).toMatchObject({ ok: true, movedFrom: null });
    map = r.ok ? r.map : map;
    r = assignKey(map, 'scene-1', 1, 'F1', 'windows');
    map = r.ok ? r.map : map;
    expect(map.bindings.filter((b) => b.action === 'scene-1').map((b) => b.key)).toEqual(['Digit1', 'F1']);
    expect(assignKey(map, 'scene-1', 2, 'F2', 'windows')).toEqual({ ok: false, why: 'full' });
    expect(assignKey(map, 'scene-1', 0, 'Control+KeyC', 'windows')).toEqual({ ok: false, why: 'edit' });
    expect(assignKey(map, 'scene-1', 0, 'Bogus', 'windows')).toEqual({ ok: false, why: 'invalid' });
    // The panic key goes to scene 2: panic has no key any more, nothing is bound twice.
    r = assignKey(map, 'scene-2', 0, 'Control+Shift+KeyP', 'windows');
    expect(r).toMatchObject({ ok: true, movedFrom: 'panic' });
    map = r.ok ? r.map : map;
    expect(map.bindings.filter((b) => b.key === 'Control+Shift+KeyP')).toEqual([{ action: 'scene-2', key: 'Control+Shift+KeyP', global: false }]);
    expect(map.bindings.some((b) => b.action === 'panic')).toBe(false);
    // A changed key replaces the one in its slot (in place).
    r = assignKey(map, 'scene-1', 0, 'Digit9', 'windows');
    map = r.ok ? r.map : map;
    expect(map.bindings.filter((b) => b.action === 'scene-1').map((b) => b.key)).toEqual(['Digit9', 'F1']);
    expect(removeKey(map, 'F1').bindings.some((b) => b.key === 'F1')).toBe(false);
  });

  it('marks keys system-wide only with a real modifier and up to the limit', () => {
    let map = defaultMap('windows');
    map = setGlobal(map, 'Control+Shift+KeyP', true);
    expect(map.bindings[0]!.global).toBe(true);
    expect(setGlobal(map, 'PageDown', true)).toBe(map);
    const keys = [...Array.from({ length: 20 }, (_, i) => `Control+Alt+F${i + 1}`), ...Array.from({ length: 13 }, (_, i) => `Control+Shift+F${i + 1}`)];
    let many = { bindings: keys.map((key, i) => ({ action: `x-${i}`, key, global: false })) };
    for (const b of many.bindings) many = setGlobal(many, b.key, true);
    expect(many.bindings.filter((b) => b.global)).toHaveLength(MAX_GLOBAL);
    expect(many.bindings.at(-1)!.global).toBe(false);
  });

  it('cleans a saved map: bad forms, reserved and doubled keys, too many keys, global without modifier', () => {
    const map = cleanMap(
      {
        bindings: [
          { action: 'panic', key: 'Shift+Control+KeyP', global: true },
          { action: 'scene-1', key: 'Control+KeyP' },
          { action: 'scene-1', key: 'Control+Shift+KeyP' },
          { action: 'scene-1', key: 'Tab' },
          { action: 'scene-1', key: 'Digit2' },
          { action: 'scene-1', key: 'Digit3' },
          { action: 'run-next', key: 'PageDown', global: true },
          { action: 'Bad id', key: 'F5' },
          { action: 'presenter-blank', key: 'KeyB' },
          'nonsense',
          null,
        ],
      },
      'windows',
    );
    expect(map.bindings).toEqual([
      { action: 'panic', key: 'Control+Shift+KeyP', global: true },
      { action: 'scene-1', key: 'Control+KeyP', global: false },
      { action: 'scene-1', key: 'Digit2', global: false },
      { action: 'run-next', key: 'PageDown', global: false },
      // An action a package registers later keeps its key.
      { action: 'presenter-blank', key: 'KeyB', global: false },
    ]);
    expect(cleanMap(null).bindings).toEqual([]);
    expect(cleanMap({ bindings: 'x' }).bindings).toEqual([]);
  });
});

describe('when a key press is a hotkey', () => {
  it('ignores repeats, composing and keys a control already took', () => {
    expect(hotkeyOfEvent(ev('KeyB'))).toBe('KeyB');
    expect(hotkeyOfEvent(ev('KeyB', {}, document.body, { repeat: true }))).toBeNull();
    expect(hotkeyOfEvent(ev('KeyB', {}, document.body, { isComposing: true }))).toBeNull();
    expect(hotkeyOfEvent(ev('ArrowUp', {}, document.body, { defaultPrevented: true }))).toBeNull();
    expect(hotkeyOfEvent(ev('ShiftLeft', { shiftKey: true }))).toBeNull();
    expect(hotkeyOfEvent(ev('Escape'))).toBeNull();
  });

  it('in a text field only ⌘ or Ctrl keys count; Space and Enter not on a button', () => {
    const input = document.body.appendChild(document.createElement('input'));
    const area = document.body.appendChild(document.createElement('textarea'));
    const button = document.body.appendChild(document.createElement('button'));
    const check = document.body.appendChild(Object.assign(document.createElement('input'), { type: 'checkbox' }));
    expect(hotkeyOfEvent(ev('KeyB', {}, input))).toBeNull();
    expect(hotkeyOfEvent(ev('KeyB', { shiftKey: true }, area))).toBeNull();
    expect(hotkeyOfEvent(ev('PageDown', {}, input))).toBeNull();
    // ⌥L types "@" on a German Mac, AltGr (= Ctrl+Alt) types Polish letters on Windows.
    expect(hotkeyOfEvent(ev('KeyL', { altKey: true }, input))).toBeNull();
    expect(hotkeyOfEvent(ev('KeyA', { ctrlKey: true, altKey: true }, input))).toBeNull();
    expect(hotkeyOfEvent(ev('KeyP', { metaKey: true, shiftKey: true }, input))).toBe('Super+Shift+KeyP');
    expect(hotkeyOfEvent(ev('KeyP', { ctrlKey: true, shiftKey: true }, area))).toBe('Control+Shift+KeyP');
    // Outside text fields: bare keys and Alt keys count.
    expect(hotkeyOfEvent(ev('KeyL', { altKey: true }, button))).toBe('Alt+KeyL');
    expect(hotkeyOfEvent(ev('KeyB', {}, check))).toBe('KeyB');
    expect(hotkeyOfEvent(ev('Space', {}, button))).toBeNull();
    expect(hotkeyOfEvent(ev('Enter', {}, check))).toBeNull();
    expect(hotkeyOfEvent(ev('Space', {}, document.body))).toBe('Space');
  });
});

describe('actions', () => {
  const run = (store: ReturnType<typeof liveStore>, id: string) => runHotkeyAction(id, { store, speech });

  it('switches scenes by place and by step (quick mode: on program; studio mode: in the preview)', () => {
    const store = liveStore();
    expect(run(store, 'scene-3')).toBe(true);
    expect(store.getState().show.programSceneId).toBe('c');
    run(store, 'scene-9');
    expect(store.getState().show.programSceneId).toBe('c');
    run(store, 'scene-prev');
    expect(store.getState().show.programSceneId).toBe('b');
    run(store, 'scene-next');
    run(store, 'scene-next');
    expect(store.getState().show.programSceneId).toBe('c');
    run(store, 'studio-mode');
    expect(studioOf(store.getState().show).on).toBe(true);
    run(store, 'scene-1');
    expect(studioOf(store.getState().show).previewSceneId).toBe('a');
    expect(store.getState().show.programSceneId).toBe('c');
    expect(run(store, 'nothing-like-this')).toBe(false);
  });

  it('takes the preview with the show transition or with a cut', () => {
    const store = liveStore();
    setStudioMode(store, true);
    store.setState((s) => ({ show: { ...s.show, studio: { ...studioOf(s.show), transition: { kind: 'fade', ms: 400, direction: 'left' } } } }));
    run(store, 'scene-2');
    run(store, 'transition');
    expect(store.getState().show.programSceneId).toBe('b');
    expect(store.getState().take?.transition.kind).toBe('fade');
    run(store, 'scene-3');
    run(store, 'cut');
    expect(store.getState().show.programSceneId).toBe('c');
    expect(store.getState().take?.transition.kind).toBe('cut');
    // The show's own transition stays.
    expect(studioOf(store.getState().show).transition.kind).toBe('fade');
  });

  it('mutes and unmutes the mixer channel at its row', () => {
    const store = liveStore();
    run(store, 'mute-2');
    expect(mixOf(store.getState().show).channels.map((c) => c.muted)).toEqual([false, true]);
    run(store, 'mute-2');
    run(store, 'mute-1');
    expect(mixOf(store.getState().show).channels.map((c) => c.muted)).toEqual([true, false]);
    const before = store.getState().show;
    run(store, 'mute-5');
    expect(store.getState().show).toBe(before);
  });

  it('drives the run sheet while one runs', () => {
    const store = liveStore();
    for (const id of ['run-next', 'run-prev', 'run-take', 'run-clear']) run(store, id);
    expect(content.calls).toEqual(['next', 'prev', 'take', 'clear']);
    content.on = false;
    expect(run(store, 'run-next')).toBe(true);
    expect(content.calls).toHaveLength(4);
  });

  it('steps and shows the verse box', () => {
    const store = liveStore();
    verses.calls = [];
    for (const id of ['verse-next', 'verse-prev', 'verse-show']) run(store, id);
    verses.shown = true;
    run(store, 'verse-show');
    expect(verses.calls).toEqual(['next', 'prev', 'show', 'hide']);
  });

  it('starts the stream and the recording only when their buttons could', () => {
    const store = liveStore();
    expect(canGoLive(store.getState())).toBe(false);
    run(store, 'stream-start');
    run(store, 'stream-stop');
    run(store, 'record-stop');
    run(store, 'record-pause');
    expect(store.getState().phase).toBe('off');
    expect(store.getState().message).toBeNull();
  });

  it('every action has a label in all three languages; packages add and remove their own', async () => {
    const { translate } = await import('../app/i18n');
    for (const a of hotkeyActions()) {
      for (const lang of ['de', 'en', 'pl'] as const) {
        const label = a.label((k, v) => translate(lang, k, v));
        expect(label.startsWith('live.'), `${a.id} ${lang}`).toBe(false);
      }
    }
    const ran: string[] = [];
    const off = registerHotkeyAction({ id: 'presenter-blank', group: 'other', label: () => 'Blank', run: () => ran.push('blank') });
    expect(hotkeyAction('presenter-blank')?.label(() => '')).toBe('Blank');
    runHotkeyAction('presenter-blank', { store: liveStore(), speech });
    expect(ran).toEqual(['blank']);
    off();
    expect(hotkeyAction('presenter-blank')).toBeNull();
    expect(() => registerHotkeyAction({ id: 'Bad.Id', group: 'other', label: () => '', run: () => undefined })).toThrow();
  });

  it('a failing action reports on the message line', async () => {
    const store = liveStore();
    const off = registerHotkeyAction({ id: 'x-fail', group: 'other', label: () => '', run: () => Promise.reject(new Error('boom')) });
    runHotkeyAction('x-fail', { store, speech });
    await vi.waitFor(() => expect(store.getState().message).toContain('boom'));
    off();
  });
});

describe('the runner', () => {
  function deps(over: Partial<Parameters<typeof startHotkeys>[2]> = {}) {
    const storage = new Map<string, string>();
    const sent: { action: string; key: string }[][] = [];
    let globalHandler: ((action: string) => void) | null = null;
    const answers = (list: { action: string; key: string }[]): LiveGlobalAnswer[] => list.map((b) => ({ ...b, registered: !b.key.includes('F12'), problem: b.key.includes('F12') ? 'in-use' : null }));
    const d = {
      storage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v) },
      setGlobal: async (list: { action: string; key: string }[]) => {
        sent.push(list);
        return answers(list);
      },
      listenGlobal: async (h: (action: string) => void) => {
        globalHandler = h;
        return () => (globalHandler = null);
      },
      target: window,
      platform: 'windows' as const,
      modalOpen: () => false,
      ...over,
    };
    return { d, storage, sent, fire: (action: string) => globalHandler?.(action) };
  }
  const press = (code: string, mods: KeyboardEventInit = {}, target: EventTarget = document.body) => {
    const e = new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true, ...mods });
    target.dispatchEvent(e);
    return e;
  };

  it('loads the saved map, saves changes and runs keys pressed in the window', async () => {
    const store = liveStore();
    const { d, storage } = deps();
    storage.set(STORAGE_KEY, JSON.stringify({ bindings: [{ action: 'scene-2', key: 'Digit2' }, { action: 'panic', key: 'Tab' }] }));
    const runner = startHotkeys(store, { current: speech }, d);
    expect(hotkeysOf(store).getState().map.bindings).toEqual([{ action: 'scene-2', key: 'Digit2', global: false }]);
    const e = press('Digit2');
    expect(e.defaultPrevented).toBe(true);
    expect(store.getState().show.programSceneId).toBe('b');
    // Typing a "3" in a text field switches nothing.
    const r = assignKey(hotkeysOf(store).getState().map, 'scene-3', 0, 'Digit3', 'windows');
    setHotkeyMap(store, r.ok ? r.map : hotkeysOf(store).getState().map);
    expect(JSON.parse(storage.get(STORAGE_KEY)!).bindings).toHaveLength(2);
    const input = document.body.appendChild(document.createElement('input'));
    expect(press('Digit3', {}, input).defaultPrevented).toBe(false);
    expect(store.getState().show.programSceneId).toBe('b');
    // While a key is recorded, keys rest.
    hotkeysOf(store).setState({ capturing: true });
    press('Digit3');
    expect(store.getState().show.programSceneId).toBe('b');
    hotkeysOf(store).setState({ capturing: false });
    press('Digit3');
    expect(store.getState().show.programSceneId).toBe('c');
    runner.dispose();
    press('Digit2');
    expect(store.getState().show.programSceneId).toBe('c');
  });

  it('a corrupt saved map gives the defaults', () => {
    const store = liveStore();
    const { d, storage } = deps();
    storage.set(STORAGE_KEY, '{not json');
    const runner = startHotkeys(store, { current: speech }, d);
    expect(hotkeysOf(store).getState().map).toEqual(defaultMap('windows'));
    runner.dispose();
  });

  it('registers global keys; a registered one runs by Rust’s event, a refused one in the window', async () => {
    const store = liveStore();
    const { d, sent, fire } = deps();
    const runner = startHotkeys(store, { current: speech }, d);
    expect(sent).toEqual([]);
    let map = hotkeysOf(store).getState().map;
    for (const [action, key] of [['scene-2', 'Control+Alt+Digit2'], ['scene-3', 'Control+Alt+F12']] as const) {
      const r = assignKey(map, action, 0, key, 'windows');
      map = r.ok ? r.map : map;
      map = setGlobal(map, key, true);
    }
    setHotkeyMap(store, map);
    await vi.waitFor(() => expect(hotkeysOf(store).getState().global['Control+Alt+F12']?.problem).toBe('in-use'));
    expect(sent.at(-1)).toEqual([
      { action: 'scene-2', key: 'Control+Alt+Digit2' },
      { action: 'scene-3', key: 'Control+Alt+F12' },
    ]);
    // Registered: the window leaves the key to Rust's event (no double run).
    expect(press('Digit2', { ctrlKey: true, altKey: true }).defaultPrevented).toBe(true);
    expect(store.getState().show.programSceneId).toBe('a');
    fire('scene-2');
    expect(store.getState().show.programSceneId).toBe('b');
    // Refused by the system: works in the window, and Rust never sends it.
    press('F12', { ctrlKey: true, altKey: true });
    expect(store.getState().show.programSceneId).toBe('c');
    fire('panic');
    fire('scene-3');
    expect(store.getState().show.programSceneId).toBe('c');
    // A key no longer global: unregistered with the next set.
    setHotkeyMap(store, setGlobal(hotkeysOf(store).getState().map, 'Control+Alt+Digit2', false));
    await vi.waitFor(() => expect(sent.at(-1)).toEqual([{ action: 'scene-3', key: 'Control+Alt+F12' }]));
    runner.dispose();
  });

  it('a window opened with global keys registers them at once', async () => {
    const store = liveStore();
    const { d, storage, sent } = deps();
    storage.set(STORAGE_KEY, JSON.stringify({ bindings: [{ action: 'panic', key: 'Control+Shift+KeyP', global: true }] }));
    const runner = startHotkeys(store, { current: speech }, d);
    await vi.waitFor(() => expect(sent).toEqual([[{ action: 'panic', key: 'Control+Shift+KeyP' }]]));
    runner.dispose();
  });

  it('a failed registration says so and is tried again with the next change', async () => {
    const store = liveStore();
    let fail = true;
    const { d } = deps({
      setGlobal: async (list) => {
        if (fail) throw new Error('[live] command only in the Live Studio window');
        return list.map((b) => ({ ...b, registered: true, problem: null }));
      },
    });
    const runner = startHotkeys(store, { current: speech }, d);
    setHotkeyMap(store, setGlobal(hotkeysOf(store).getState().map, 'Control+Shift+KeyP', true));
    await vi.waitFor(() => expect(store.getState().message).not.toBeNull());
    fail = false;
    const r = assignKey(hotkeysOf(store).getState().map, 'cut', 0, 'Control+Alt+KeyC', 'windows');
    setHotkeyMap(store, r.ok ? setGlobal(r.map, 'Control+Alt+KeyC', true) : hotkeysOf(store).getState().map);
    await vi.waitFor(() => expect(hotkeysOf(store).getState().global['Control+Shift+KeyP']?.registered).toBe(true));
    runner.dispose();
  });
});
