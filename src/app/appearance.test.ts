import { describe, expect, it, vi } from 'vitest';
import { resolveScheme } from '../theme/theme';
import { actionDef, actionForKey, closeAllPanels, formatKeys } from './actions';
import { useSettings } from './store';
import { setDockApi } from './workspaceApi';

describe('appearance', () => {
  it('system follows the OS between light and dark', () => {
    expect(resolveScheme('system', true)).toBe('dark');
    expect(resolveScheme('system', false)).toBe('light');
  });
  it('a fixed choice ignores the OS', () => {
    expect(resolveScheme('black', false)).toBe('black');
    expect(resolveScheme('light', true)).toBe('light');
  });
  it('setScheme fixes the mode, setThemeMode(system) keeps the current theme until the OS says', () => {
    const s = useSettings.getState();
    s.setScheme('dark');
    expect(useSettings.getState()).toMatchObject({ scheme: 'dark', themeMode: 'dark' });
    s.setThemeMode('system');
    expect(useSettings.getState()).toMatchObject({ scheme: 'dark', themeMode: 'system' });
    s.setEffectiveScheme('light');
    expect(useSettings.getState()).toMatchObject({ scheme: 'light', themeMode: 'system' });
    s.setThemeMode('black');
    expect(useSettings.getState()).toMatchObject({ scheme: 'black', themeMode: 'black' });
  });
});

describe('zoom and panels', () => {
  it('zoom setting is clamped', () => {
    useSettings.getState().setZoom(5);
    expect(useSettings.getState().zoom).toBe(1.6);
    useSettings.getState().setZoom(1);
  });
  it('⌘+ ⌘− ⌘0 are zoom, text size moved to ⌥⌘', () => {
    expect(actionDef('zoom-in')?.keys).toBe('mod+=');
    expect(actionDef('zoom-out')?.keys).toBe('mod+-');
    expect(actionDef('zoom-reset')?.keys).toBe('mod+0');
    expect(actionDef('font-bigger')?.keys).toBe('mod+alt+=');
    expect(formatKeys('mod+shift+w', true)).toBe('⇧⌘W');
    const e = { key: '0', code: 'Digit0', metaKey: false, ctrlKey: true, shiftKey: false, altKey: false } as KeyboardEvent;
    expect(actionForKey(e)).toBe('zoom-reset');
  });
  it('close all panels closes every panel', () => {
    const close = vi.fn();
    setDockApi({ panels: [{ api: { close } }, { api: { close } }, { api: { close } }] } as never);
    closeAllPanels();
    expect(close).toHaveBeenCalledTimes(3);
    setDockApi(null as never);
  });
});
