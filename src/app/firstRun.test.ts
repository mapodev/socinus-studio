import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_BIBLE, FIRST_PASSAGE, detectUiLang } from './firstRun';

/** Minimal localStorage for the persisted stores. */
class MemoryStorage {
  private map = new Map<string, string>();
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, String(v));
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
  clear() {
    this.map.clear();
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null;
  }
  get length() {
    return this.map.size;
  }
}
// Node's own experimental localStorage does not persist without a file: always use the memory one.
Object.defineProperty(globalThis, 'localStorage', { value: new MemoryStorage(), configurable: true, writable: true });
// zustand's persist reads `window.localStorage`.
(globalThis as { window?: unknown }).window ??= globalThis;

describe('detectUiLang', () => {
  it('takes the first supported OS language', () => {
    expect(detectUiLang(['de-DE', 'en-US'])).toBe('de');
    expect(detectUiLang(['de-CH'])).toBe('de');
    expect(detectUiLang(['pl-PL', 'de'])).toBe('pl');
    expect(detectUiLang(['en-GB'])).toBe('en');
    expect(detectUiLang(['fr-FR', 'pl'])).toBe('pl');
    expect(detectUiLang(['es_ES'])).toBe('en');
    expect(detectUiLang([])).toBe('de');
  });
});

describe('first-run defaults', () => {
  beforeEach(() => localStorage.clear());

  it('chooses the Bible from the UI language', () => {
    expect(DEFAULT_BIBLE).toEqual({ de: 'LUT1912', en: 'BSB', pl: 'PLBG' });
  });

  it('opens at John 1 with the study layout', async () => {
    const { TEMPLATES } = await import('./templates/builtins');
    expect(FIRST_PASSAGE).toEqual({ book: 43, chapter: 1 });
    const { useLinks } = await import('./store');
    expect(useLinks.getState().passage.A).toEqual({ book: 43, chapter: 1 });
    expect(TEMPLATES[0]!.id).toBe('study');
  });

  it('switches the default Bible with the UI language and remembers a choice per language', async () => {
    const { useSettings } = await import('./store');
    const s = useSettings.getState();
    s.setUiLang('pl');
    expect(useSettings.getState().defaultVersion).toBe('PLBG');
    s.setUiLang('en');
    expect(useSettings.getState().defaultVersion).toBe('BSB');
    useSettings.getState().setDefaultVersion('KJV');
    s.setUiLang('de');
    expect(useSettings.getState().defaultVersion).toBe('LUT1912');
    s.setUiLang('en');
    expect(useSettings.getState().defaultVersion).toBe('KJV');
  });

  it('keeps reader options and hint state in the store', async () => {
    const { useSettings } = await import('./store');
    expect(useSettings.getState()).toMatchObject({ verseNumbers: true, redLetters: true, paragraphs: false, hintsDismissed: false });
    useSettings.getState().setReaderOption('paragraphs', true);
    useSettings.getState().setHintsDismissed(true);
    expect(useSettings.getState()).toMatchObject({ paragraphs: true, hintsDismissed: true });
    expect(JSON.parse(localStorage.getItem('sozzini.settings')!).state).toMatchObject({ paragraphs: true, hintsDismissed: true });
  });

  it('falls back to a known UI language when the saved one is unknown', async () => {
    const { useSettings, handleSettingsStorage } = await import('./store');
    const before = useSettings.getState().uiLang;
    localStorage.setItem('sozzini.settings', JSON.stringify({ state: { uiLang: 'cs', paragraphs: true }, version: 0 }));
    handleSettingsStorage('sozzini.settings');
    await new Promise((r) => setTimeout(r, 0));
    expect(useSettings.getState()).toMatchObject({ uiLang: before, paragraphs: true });
  });

  it('leaves settings to the cross-window sync while it runs (no second, rebuilding channel)', async () => {
    const { useSettings, handleSettingsStorage, setSettingsStateSync } = await import('./store');
    useSettings.setState({ paragraphs: false });
    localStorage.setItem('sozzini.settings', JSON.stringify({ state: { paragraphs: true }, version: 0 }));
    setSettingsStateSync(true);
    try {
      const before = useSettings.getState().evening;
      handleSettingsStorage('sozzini.settings');
      await new Promise((r) => setTimeout(r, 0));
      expect(useSettings.getState().paragraphs).toBe(false);
      expect(useSettings.getState().evening).toBe(before);
    } finally {
      setSettingsStateSync(false);
    }
    handleSettingsStorage('sozzini.settings');
    await new Promise((r) => setTimeout(r, 0));
    expect(useSettings.getState().paragraphs).toBe(true);
  });

  it('keeps the first-steps strip dismissed against stale settings and syncs windows', async () => {
    const { useSettings, handleSettingsStorage, HINTS_DONE_KEY } = await import('./store');
    useSettings.getState().setHintsDismissed(true);
    expect(localStorage.getItem(HINTS_DONE_KEY)).toBe('1');
    // Another window with stale state writes `hintsDismissed: false` into the settings.
    localStorage.setItem('sozzini.settings', JSON.stringify({ state: { paragraphs: true, hintsDismissed: false }, version: 0 }));
    handleSettingsStorage('sozzini.settings');
    await new Promise((r) => setTimeout(r, 0));
    expect(useSettings.getState()).toMatchObject({ paragraphs: true, hintsDismissed: true });
    // A stale in-memory window changing another setting does not bring it back.
    useSettings.setState({ hintsDismissed: false });
    useSettings.getState().setReaderOption('headings', false);
    expect(JSON.parse(localStorage.getItem('sozzini.settings')!).state.hintsDismissed).toBe(true);
    // Only the explicit action shows it again.
    useSettings.getState().setHintsDismissed(false);
    expect(localStorage.getItem(HINTS_DONE_KEY)).toBeNull();
    expect(useSettings.getState().hintsDismissed).toBe(false);
  });
});
