// @vitest-environment happy-dom
/**
 * The docks of the Live Studio (package P): the standard layout, closing and opening docks without
 * unmounting their panels, moving and floating through the dock menu (also by keyboard), presets,
 * reset, lock, saving and restoring the layout, and the layout hotkeys. The panels themselves are
 * stand-ins here (their own tests cover them); the dock list's ids, names and kinds are the real ones.
 */
import { useEffect } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveSettings } from '../../ipc/api';

const life = vi.hoisted(() => ({ mounts: {} as Record<string, number>, unmounts: {} as Record<string, number> }));

vi.mock('./docks', async (original) => {
  const real = await original<typeof import('./docks')>();
  const bodies = Object.fromEntries(
    Object.entries(real.DOCK_BODIES).map(([id, body]) => {
      function StandIn() {
        useEffect(() => {
          life.mounts[id] = (life.mounts[id] ?? 0) + 1;
          return () => void (life.unmounts[id] = (life.unmounts[id] ?? 0) + 1);
        }, []);
        return (
          <section className="live-section" data-testid={`body-${id}`}>
            <h2>{id}</h2>
            <button type="button">inside {id}</button>
          </section>
        );
      }
      return [id, { ...body, Body: StandIn }];
    }),
  );
  return { ...real, DOCK_BODIES: bodies };
});

const { createLiveStore, LiveStoreContext } = await import('../store');
const { useSettings } = await import('../../app/store');
const { hotkeyAction } = await import('../hotkeys');
const { DOCK_IDS, LAYOUT_KEY, PROGRAM, readPrefs, buildLayout, PRESETS } = await import('../layout');
const { StudioLayout, layoutControllerOf } = await import('./StudioLayout');
await import('../texts');

const settings: LiveSettings = {
  config: { destinations: [], video: '720p30' },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
};

async function settle() {
  for (let i = 0; i < 6; i++) await act(async () => undefined);
}

async function studio() {
  const store = createLiveStore(settings);
  const view = render(
    <LiveStoreContext value={store}>
      <StudioLayout />
    </LiveStoreContext>,
  );
  await settle();
  return { store, view };
}

const tab = (name: string) => screen.queryByRole('tab', { name });
const body = (id: string) => screen.getByTestId(`body-${id}`);
const groupOf = (el: Element) => el.closest('.dv-groupview');
const parked = (id: string) => !!body(id).closest('.live-parking');

async function openLayout() {
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Layout' })));
  return screen.getByRole('dialog', { name: 'Dock layout' });
}

async function menuItem(name: string) {
  await act(async () => void fireEvent.click(screen.getByRole('menuitem', { name })));
  await settle();
}

beforeEach(() => {
  useSettings.setState({ uiLang: 'en' });
  localStorage.removeItem(LAYOUT_KEY);
  life.mounts = {};
  life.unmounts = {};
});
afterEach(() => {
  cleanup();
  localStorage.removeItem(LAYOUT_KEY);
});

describe('studio docks', () => {
  it('starts in the standard layout: a tab per dock, the program without one, every panel mounted once', async () => {
    await studio();
    for (const name of ['Scenes', 'Layers', 'Audio mixer', 'Transitions', 'Controls', 'Stats', 'Properties', 'Bible', 'Recording', 'Hotkeys']) expect(tab(name), name).toBeTruthy();
    expect(tab('Preview and program')).toBeNull();
    expect(screen.getAllByRole('tab')).toHaveLength(DOCK_IDS.length - 1);
    for (const id of DOCK_IDS) expect(life.mounts[id], id).toBe(1);
    expect(parked(PROGRAM)).toBe(false);
    // The tab names the dock: a lone section keeps its heading for screen readers only.
    expect(body('scenes').closest('.live-pane')?.className).toContain('live-dock');
    expect(body('stats').closest('.live-pane')?.className).toContain('live-side');
  });

  it('closes a dock without unmounting its panel and opens it again from the layout popover', async () => {
    await studio();
    const mixer = body('mixer');
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Close Audio mixer' })));
    await settle();
    expect(tab('Audio mixer')).toBeNull();
    expect(parked('mixer')).toBe(true);
    expect(life.unmounts.mixer).toBeUndefined();
    const dialog = await openLayout();
    const box = within(dialog).getByRole('checkbox', { name: 'Audio mixer' }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    await act(async () => void fireEvent.click(box));
    await settle();
    expect(tab('Audio mixer')).toBeTruthy();
    expect(body('mixer')).toBe(mixer);
    expect(parked('mixer')).toBe(false);
    expect(life.mounts.mixer).toBe(1);
    // It comes back as a tab next to its first open neighbour (the cameras of the setup group).
    expect(groupOf(tab('Audio mixer')!)).toBe(groupOf(tab('Cameras')!));
  });

  it('moves, floats and closes a dock through its menu, also from the keyboard', async () => {
    await studio();
    const stats = tab('Stats')!;
    stats.focus();
    await act(async () => void fireEvent.keyDown(stats, { key: 'F10', shiftKey: true }));
    const menu = screen.getByRole('menu', { name: 'Dock Stats' });
    expect(within(menu).getByRole('menuitem', { name: 'Float' })).toBeTruthy();
    await menuItem('Move to');
    await menuItem('Scenes');
    await menuItem('As a tab');
    expect(groupOf(tab('Stats')!)).toBe(groupOf(tab('Scenes')!));

    await act(async () => void fireEvent.keyDown(tab('Stats')!, { key: 'ContextMenu' }));
    await menuItem('Float');
    expect(tab('Stats')!.closest('.dv-resize-container')).toBeTruthy();
    expect(life.mounts.stats).toBe(1);

    await act(async () => void fireEvent.keyDown(tab('Stats')!, { key: 'ContextMenu' }));
    await menuItem('Close');
    expect(tab('Stats')).toBeNull();
    expect(life.unmounts.stats).toBeUndefined();
  });

  it('switches presets, restores the standard and saves the arrangement', async () => {
    await studio();
    let dialog = await openLayout();
    await act(async () => void fireEvent.click(within(dialog).getByRole('button', { name: /^Production/ })));
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect((readPrefs().layout as { grid: { orientation: string } }).grid.orientation).toBe('VERTICAL');
    expect(screen.getAllByRole('tab')).toHaveLength(DOCK_IDS.length - 1);
    for (const id of DOCK_IDS) expect(life.mounts[id], id).toBe(1);

    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Close Hotkeys' })));
    await settle();
    dialog = await openLayout();
    await act(async () => void fireEvent.click(within(dialog).getByRole('button', { name: /Restore the standard layout/ })));
    await settle();
    expect(tab('Hotkeys')).toBeTruthy();
    expect((readPrefs().layout as { grid: { orientation: string } }).grid.orientation).toBe('HORIZONTAL');
  });

  it('restores the saved layout at the next start, with closed docks still closed', async () => {
    const first = await studio();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Close Templates' })));
    await settle();
    first.view.unmount();
    expect(readPrefs().known).toEqual([...DOCK_IDS]);
    await studio();
    expect(tab('Templates')).toBeNull();
    expect(tab('Library')).toBeTruthy();
    expect(life.mounts.templates).toBe(2);
  });

  it('opens a dock a newer version added next to its neighbours, and survives a broken saved layout', async () => {
    const saved = buildLayout(PRESETS.standard, (id) => id) as unknown as { panels: Record<string, unknown>; grid: { root: unknown } };
    delete saved.panels.stats;
    const strip = (n: { type: string; data: unknown }): void => {
      if (n.type === 'leaf') {
        const d = n.data as { views: string[]; activeView?: string };
        d.views = d.views.filter((v) => v !== 'stats');
        if (d.activeView === 'stats') d.activeView = d.views[0];
      } else (n.data as { type: string; data: unknown }[]).forEach(strip);
    };
    strip(saved.grid.root as { type: string; data: unknown });
    localStorage.setItem(LAYOUT_KEY, JSON.stringify({ v: 1, layout: saved, known: DOCK_IDS.filter((id) => id !== 'stats'), locked: false, appearance: 'dark' }));
    const first = await studio();
    expect(tab('Stats')).toBeTruthy();
    first.view.unmount();

    localStorage.setItem(LAYOUT_KEY, JSON.stringify({ v: 1, layout: { grid: { root: 'x' }, panels: {} }, known: null, locked: false, appearance: 'dark' }));
    await studio();
    expect(screen.getAllByRole('tab')).toHaveLength(DOCK_IDS.length - 1);
  });

  it('opens in the standard layout over a stale or hostile stored layout and forgets it (QA2 Live #1)', async () => {
    const good = () => JSON.parse(JSON.stringify(buildLayout(PRESETS.standard, (id) => id))) as Record<string, unknown> & { grid: Record<string, unknown> };
    // Its grid is nested 6,000 deep, written as text: JSON.stringify overflows the stack of Node 24 on it.
    const deep = good();
    const nested = '{"type":"branch","size":1,"data":['.repeat(6000) + JSON.stringify(deep.grid.root) + ']}'.repeat(6000);
    deep.grid = { ...deep.grid, root: 'NESTED' };
    const hostile = [{ ...good(), floatingGroups: 'stale' }, { ...good(), floatingGroups: [null] }, { ...good(), popoutGroups: { 0: 'x' } }, deep];
    for (const layout of hostile) {
      const text = JSON.stringify({ v: 1, layout, known: null, locked: false, appearance: 'app' }).replace('"NESTED"', () => nested);
      expect(text.length).toBeLessThan(256 * 1024);
      localStorage.setItem(LAYOUT_KEY, text);
      const { view } = await studio();
      expect(screen.getAllByRole('tab')).toHaveLength(DOCK_IDS.length - 1);
      expect(tab('Preview and program')).toBeNull();
      // One that cannot be restored is gone from the store (a later save may write the new
      // layout); the appearance stays. The others lost only their junk on the way in.
      const after = readPrefs();
      expect(after.appearance).toBe('app');
      if (layout === deep) expect(JSON.stringify(after.layout).length).toBeLessThan(16 * 1024);
      view.unmount();
    }
  });

  it('locks the docks: no closing or moving until unlocked; the choice is saved', async () => {
    await studio();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Lock docks' })));
    await settle();
    expect(screen.queryByRole('button', { name: 'Close Scenes' })).toBeNull();
    expect(readPrefs().locked).toBe(true);
    await act(async () => void fireEvent.keyDown(tab('Scenes')!, { key: 'Delete' }));
    await settle();
    expect(tab('Scenes')).toBeTruthy();
    const dialog = await openLayout();
    expect((within(dialog).getByRole('checkbox', { name: 'Scenes' }) as HTMLInputElement).disabled).toBe(true);
    await act(async () => void fireEvent.keyDown(tab('Scenes')!, { key: 'ContextMenu' }));
    expect((screen.getByRole('menuitem', { name: 'Close' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => void fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' }));
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Unlock docks' })));
    await settle();
    expect(screen.getByRole('button', { name: 'Close Scenes' })).toBeTruthy();
    expect(readPrefs().locked).toBe(false);
    await act(async () => void fireEvent.keyDown(tab('Scenes')!, { key: 'Delete' }));
    await settle();
    expect(tab('Scenes')).toBeNull();
  });

  it('runs the layout hotkeys: presets, reset and lock', async () => {
    const { store } = await studio();
    expect(layoutControllerOf(store)).not.toBeNull();
    const run = async (id: string) => {
      await act(async () => void hotkeyAction(id)!.run({ store } as never));
      await settle();
    };
    await run('layout-3');
    expect((readPrefs().layout as { grid: { orientation: string } }).grid.orientation).toBe('VERTICAL');
    await run('layout-reset');
    expect((readPrefs().layout as { grid: { orientation: string } }).grid.orientation).toBe('HORIZONTAL');
    await run('layout-lock');
    expect(readPrefs().locked).toBe(true);
    expect(screen.getByRole('button', { name: 'Unlock docks' })).toBeTruthy();
    expect(hotkeyAction('layout-1')!.label((k: string, v?: Record<string, string | number>) => `${k}${v ? JSON.stringify(v) : ''}`)).toContain('live.layout.hotkey.preset');
  });

  it('chooses the appearance in the popover and closes it with Escape', async () => {
    await studio();
    const dialog = await openLayout();
    await act(async () => void fireEvent.click(within(dialog).getByRole('radio', { name: 'Like the app' })));
    expect(readPrefs().appearance).toBe('app');
    await act(async () => void fireEvent.keyDown(dialog, { key: 'Escape' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Layout' }));
  });
});
