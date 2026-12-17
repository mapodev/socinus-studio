import { describe, expect, it, vi } from 'vitest';
import { clockMinutes, clockText, effectiveScheme, EVENING_DEFAULT, inEvening, msUntilEveningSwitch, resolveScheme } from '../theme/theme';
import { actionDef, actionForKey, closeAllPanels, formatKeys } from './actions';
import { useSettings } from './store';
import { setDockApi } from './workspaceApi';

describe('appearance', () => {
  it('system follows the OS between light and dark', () => {
    expect(resolveScheme('system', true, EVENING_DEFAULT)).toBe('dark');
    expect(resolveScheme('system', false, EVENING_DEFAULT)).toBe('light');
  });
  it('a fixed choice ignores the OS', () => {
    expect(resolveScheme('black', false, EVENING_DEFAULT)).toBe('black');
    expect(resolveScheme('light', true, EVENING_DEFAULT)).toBe('light');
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
    s.setScheme('cream');
    expect(useSettings.getState()).toMatchObject({ scheme: 'cream', themeMode: 'cream' });
  });
  it('the system never picks cream or black on its own', () => {
    expect(resolveScheme('cream', true, EVENING_DEFAULT)).toBe('cream');
    expect([resolveScheme('system', true, EVENING_DEFAULT), resolveScheme('system', false, EVENING_DEFAULT)]).toEqual(['dark', 'light']);
  });
  it('theme-next cycles light, cream, dark, black', () => {
    const s = useSettings.getState();
    s.setScheme('light');
    const seen: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      void actionDef('theme-next')!.run();
      seen.push(useSettings.getState().scheme);
    }
    expect(seen).toEqual(['cream', 'dark', 'black', 'light']);
    expect(actionDef('theme-cream')?.labelKey).toBe('action.theme.cream');
    expect(actionDef('theme-evening')?.labelKey).toBe('action.theme.evening');
  });
});

describe('automatic evening mode (local clock only)', () => {
  const at = (h: number, m = 0, sec = 0) => new Date(2026, 11, 7, h, m, sec);
  const w = { start: 19 * 60, end: 7 * 60, scheme: 'cream' as const };

  it('is cream from 19:00 to 07:00 by default, light during the day', () => {
    expect(EVENING_DEFAULT).toEqual(w);
    expect(resolveScheme('evening', true, w, at(12))).toBe('light');
    expect(resolveScheme('evening', false, w, at(19))).toBe('cream');
    expect(resolveScheme('evening', false, w, at(23, 59))).toBe('cream');
    expect(resolveScheme('evening', false, w, at(6, 59))).toBe('cream');
    expect(resolveScheme('evening', false, w, at(7))).toBe('light');
    expect(resolveScheme('evening', false, { ...w, scheme: 'dark' }, at(22))).toBe('dark');
  });

  it('every window resolves the theme from the saved evening hours and scheme', () => {
    // 18:00-08:00 in black: the popup and the backup window must agree with the workspace.
    const evening = { start: 18 * 60, end: 8 * 60, scheme: 'black' as const };
    expect(effectiveScheme({ themeMode: 'evening', evening }, false, at(18, 30))).toBe('black');
    expect(effectiveScheme({ themeMode: 'evening', evening }, false, at(7, 30))).toBe('black');
    expect(effectiveScheme({ themeMode: 'evening', evening }, false, at(12))).toBe('light');
    expect(effectiveScheme({ themeMode: 'system', evening }, true, at(12))).toBe('dark');
  });

  it('handles a window inside one day and an empty window', () => {
    const inside = { start: 18 * 60, end: 22 * 60, scheme: 'cream' as const };
    expect(inEvening(at(17, 59), inside)).toBe(false);
    expect(inEvening(at(18), inside)).toBe(true);
    expect(inEvening(at(22), inside)).toBe(false);
    expect(inEvening(at(20), { ...inside, end: inside.start })).toBe(false);
  });

  it('waits exactly until the next switch', () => {
    expect(msUntilEveningSwitch(at(18, 59, 30), w)).toBe(30_000);
    expect(msUntilEveningSwitch(at(19), w)).toBe(12 * 60 * 60_000);
    expect(msUntilEveningSwitch(at(12), w)).toBe(7 * 60 * 60_000);
    expect(msUntilEveningSwitch(at(6, 59, 59), w)).toBe(1000);
  });

  it('reads and writes the time fields', () => {
    expect(clockText(19 * 60)).toBe('19:00');
    expect(clockText(7 * 60 + 5)).toBe('07:05');
    expect(clockMinutes('21:30')).toBe(21 * 60 + 30);
    expect(clockMinutes('')).toBeNull();
    expect(clockMinutes('25:00')).toBeNull();
  });

  it('stores the window; selecting the mode keeps the theme until the shell resolves it', () => {
    const s = useSettings.getState();
    s.setScheme('light');
    s.setThemeMode('evening');
    expect(useSettings.getState()).toMatchObject({ themeMode: 'evening', scheme: 'light' });
    s.setEvening({ start: 20 * 60 });
    expect(useSettings.getState().evening).toEqual({ ...EVENING_DEFAULT, start: 20 * 60 });
    s.setEvening(EVENING_DEFAULT);
    s.setScheme('light');
  });
});

describe('zoom and panels', () => {
  it('zoom setting is clamped', () => {
    useSettings.getState().setZoom(5);
    expect(useSettings.getState().zoom).toBe(2);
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
