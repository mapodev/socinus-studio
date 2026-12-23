// @vitest-environment happy-dom
/**
 * The hotkeys panel (package L): the side list of bound keys, recording a key by pressing it,
 * refused and moved keys, the system-wide switch, reset, and the keys running in the window.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveGlobalBinding, LiveSettings } from '../../ipc/api';

const ipc = vi.hoisted(() => ({ sets: [] as LiveGlobalBinding[][], confirm: true }));

vi.mock('../../ipc/api', async (original) => ({
  ...(await original<typeof import('../../ipc/api')>()),
  listenHere: async () => () => undefined,
  liveHotkeysApi: {
    set: async (bindings: LiveGlobalBinding[]) => {
      ipc.sets.push(bindings);
      return bindings.map((b) => ({ ...b, registered: !b.key.endsWith('F12'), problem: b.key.endsWith('F12') ? 'in-use' : null }));
    },
  },
}));
vi.mock('../../app/confirm', () => ({ confirmStep: async () => ipc.confirm }));

const { createLiveStore, LiveStoreContext } = await import('../store');
const { useSettings } = await import('../../app/store');
const { addScene } = await import('../scene/edit');
const { hotkeysOf, keyLabel, STORAGE_KEY } = await import('../hotkeys');
const { PLATFORM } = await import('../../app/platform');
const { HotkeysPanel } = await import('./HotkeysPanel');

const settings: LiveSettings = {
  config: { destinations: [], video: '720p30' },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
};
const mac = PLATFORM === 'macos';
const mod = mac ? { metaKey: true } : { ctrlKey: true };
const panicKey = mac ? 'Super+Shift+KeyP' : 'Control+Shift+KeyP';

function setup() {
  const store = createLiveStore(settings);
  let show = store.getState().show;
  show = { ...show, scenes: [{ ...show.scenes[0]!, id: 'a', name: 'Welcome' }], programSceneId: 'a' };
  show = addScene(addScene(show, 'Talk', 'b'), 'Pause', 'c');
  store.setState({ show });
  render(
    <LiveStoreContext value={store}>
      <HotkeysPanel />
    </LiveStoreContext>,
  );
  return store;
}

const sheet = () => screen.getByRole('dialog', { name: 'Hotkeys' });
const row = (name: string | RegExp) => screen.getAllByRole('listitem').find((li) => li.classList.contains('live-hotkeys-row') && within(li).queryByText(name))!;

async function record(addLabel: string | RegExp, code: string, mods: KeyboardEventInit = {}) {
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: addLabel })));
  const capture = screen.getByRole('button', { name: /^Press the keys/ });
  expect(document.activeElement).toBe(capture);
  await act(async () => void fireEvent.keyDown(capture, { code, ...mods }));
}

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  localStorage.clear();
  ipc.sets = [];
  ipc.confirm = true;
});
afterEach(cleanup);

describe('HotkeysPanel', () => {
  it('lists the default keys and runs them in the window', async () => {
    const store = setup();
    const summary = screen.getByRole('heading', { name: 'Hotkeys', level: 2 }).closest('section')!;
    expect(within(summary).getByText('Panic: safe scene')).toBeTruthy();
    expect(within(summary).getByText(keyLabel(panicKey))).toBeTruthy();
    expect(within(summary).getByText('Run sheet: next')).toBeTruthy();
    // No global keys: nothing is sent to Rust.
    expect(ipc.sets).toEqual([]);
    store.setState((s) => ({ show: { ...s.show, studio: { on: false, previewSceneId: 'a', transition: { kind: 'cut', ms: 300, direction: 'left' }, panicSceneId: 'c' } } }));
    await act(async () => void fireEvent.keyDown(window, { code: 'KeyP', shiftKey: true, ...mod }));
    expect(store.getState().show.programSceneId).toBe('c');
  });

  it('records a key by pressing it; Escape cancels; the key is saved and works', async () => {
    const store = setup();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Edit …' })));
    // Outside the dock, which would cut it (Sheet.tsx).
    expect(sheet().closest('.live-hotkeys')).toBeNull();
    expect(row('Scene 2 · Talk')).toBeTruthy();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Add a key for “Scene 2 · Talk”' })));
    const capture = screen.getByRole('button', { name: /^Press the keys/ });
    // Modifiers alone wait; Escape cancels without binding.
    await act(async () => void fireEvent.keyDown(capture, { code: 'ShiftLeft', shiftKey: true }));
    expect(screen.getByRole('button', { name: /^Press the keys/ })).toBe(capture);
    await act(async () => void fireEvent.keyDown(capture, { code: 'Escape', key: 'Escape' }));
    expect(screen.queryByRole('button', { name: /^Press the keys/ })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Hotkeys' })).toBeTruthy();
    await record('Add a key for “Scene 2 · Talk”', 'Digit2');
    expect(hotkeysOf(store).getState().map.bindings).toContainEqual({ action: 'scene-2', key: 'Digit2', global: false });
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).bindings).toContainEqual({ action: 'scene-2', key: 'Digit2', global: false });
    expect(within(row('Scene 2 · Talk')).getByText('2')).toBeTruthy();
    // The key works (focus outside text fields).
    (document.activeElement as HTMLElement | null)?.blur();
    await act(async () => void fireEvent.keyDown(document.body, { code: 'Digit2' }));
    expect(store.getState().show.programSceneId).toBe('b');
  });

  it('refuses reserved keys, moves a key from another action and warns about shared keys', async () => {
    const store = setup();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Edit …' })));
    await record('Add a key for “Transition (preview to program)”', 'KeyC', mod);
    expect(within(row('Transition (preview to program)')).getByRole('status').textContent).toContain('Editing needs these keys');
    expect(hotkeysOf(store).getState().map.bindings.some((b) => b.action === 'transition')).toBe(false);
    await record('Add a key for “Cut (preview to program)”', 'KeyP', { shiftKey: true, ...mod });
    expect(within(row('Cut (preview to program)')).getByRole('status').textContent).toBe('The key belonged to “Panic: safe scene” and moved here.');
    expect(hotkeysOf(store).getState().map.bindings.filter((b) => b.key === panicKey)).toEqual([{ action: 'cut', key: panicKey, global: false }]);
    await record('Add a key for “Transition (preview to program)”', 'Space');
    expect(within(row('Transition (preview to program)')).getByText(/Lists and the canvas use this key too/)).toBeTruthy();
  });

  it('marks a key system-wide only with a modifier and shows what the system refused', async () => {
    const store = setup();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Edit …' })));
    const nextRow = row('Run sheet: next');
    const globe = within(nextRow).getByRole('button', { name: 'System-wide (also while another app is in front)' }) as HTMLButtonElement;
    expect(globe.disabled).toBe(true);
    await record('Add a key for “Scene 3 · Pause”', 'F12', { ctrlKey: true, altKey: true });
    const sceneRow = row('Scene 3 · Pause');
    await act(async () => void fireEvent.click(within(sceneRow).getByRole('button', { name: 'System-wide (also while another app is in front)' })));
    expect(ipc.sets.at(-1)).toEqual([{ action: 'scene-3', key: 'Control+Alt+F12' }]);
    await vi.waitFor(() => expect(within(row('Scene 3 · Pause')).getByText(/Another program uses these keys/)).toBeTruthy());
    expect(hotkeysOf(store).getState().map.bindings).toContainEqual({ action: 'scene-3', key: 'Control+Alt+F12', global: true });
    // The side list says so too.
    const summary = screen.getByRole('heading', { name: 'Hotkeys', level: 2 }).closest('section')!;
    expect(within(summary).getByText(/1 system-wide key\(s\) work in the Live Studio only/)).toBeTruthy();
  });

  it('removes keys and resets to the defaults after asking', async () => {
    const store = setup();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Edit …' })));
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: `Remove key ${keyLabel('PageDown')}` })));
    expect(hotkeysOf(store).getState().map.bindings.some((b) => b.key === 'PageDown')).toBe(false);
    ipc.confirm = false;
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /Defaults/ })));
    expect(hotkeysOf(store).getState().map.bindings.some((b) => b.key === 'PageDown')).toBe(false);
    ipc.confirm = true;
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /Defaults/ })));
    expect(hotkeysOf(store).getState().map.bindings.map((b) => b.key)).toEqual([panicKey, 'PageDown', 'PageUp', 'KeyB', 'Period']);
    await act(async () => void fireEvent.keyDown(window, { key: 'Escape', code: 'Escape' }));
    expect(screen.queryByRole('dialog', { name: 'Hotkeys' })).toBeNull();
  });
});
