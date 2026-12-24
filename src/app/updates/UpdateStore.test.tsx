// @vitest-environment happy-dom
// The Store editions (Rust `update_mode` answers "store", Cargo feature `store`): the app never
// checks for updates, and where the updater was, it says that the Store updates it (the Microsoft
// Store on Windows, the Mac App Store on macOS, the Snap Store on Linux).
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpdateInfo, UpdateMode } from '../../ipc/updates';

const api = vi.hoisted(() => ({
  check: vi.fn<() => Promise<UpdateInfo | null>>(() => Promise.resolve(null)),
  install: vi.fn<() => Promise<void>>(),
  restart: vi.fn<() => Promise<void>>(),
  openPage: vi.fn<() => Promise<void>>(),
  onProgress: vi.fn(() => Promise.resolve(() => undefined)),
  onFlush: vi.fn(() => Promise.resolve(() => undefined)),
  flushed: vi.fn<() => Promise<void>>(() => Promise.resolve()),
  mode: vi.fn<() => Promise<UpdateMode>>(() => Promise.resolve('store')),
}));
const os = vi.hoisted(() => ({ platform: 'windows' as import('../platform').Platform }));
vi.mock('../platform', async (orig) => ({
  ...(await orig<typeof import('../platform')>()),
  get PLATFORM() {
    return os.platform;
  },
}));
vi.mock('../../ipc/updates', () => ({ updatesApi: api }));
vi.mock('../../ipc/api', async (orig) => ({ ...(await orig<typeof import('../../ipc/api')>()), inTauri: () => true }));
vi.mock('../../ipc/windows', async (orig) => ({ ...(await orig<typeof import('../../ipc/windows')>()), currentLabel: () => 'main' }));

const { version } = await import('../../../package.json');
const { UpdateDialog } = await import('./UpdateDialog');
const { UpdateSettings } = await import('./UpdateSettings');
const { checkForUpdates, loadUpdateMode, startupCheck, storeKey, useUpdateDialog, useUpdateMode, useUpdatePrefs } = await import('./updates');
const { translate, UI_LANGS } = await import('../i18n');
const { useSettings } = await import('../store');

beforeEach(() => {
  os.platform = 'windows';
  useSettings.setState({ uiLang: 'en', autoUpdateCheck: true });
  useUpdatePrefs.setState({ lastCheck: null, skipped: null });
  useUpdateDialog.setState({ phase: { kind: 'closed' } });
  for (const f of Object.values(api)) f.mockClear();
});
afterEach(cleanup);

describe('Microsoft Store edition', () => {
  it('asks Rust once how it is updated', async () => {
    expect(await loadUpdateMode()).toBe('store');
    expect(await loadUpdateMode()).toBe('store');
    expect(useUpdateMode.getState().mode).toBe('store');
    expect(api.mode.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it('answers "Check for Updates…" with the Store notice and never checks', async () => {
    render(<UpdateDialog />);
    await act(() => checkForUpdates(true));
    const dialog = screen.getByRole('dialog', { name: 'Check for Updates' });
    expect(dialog.textContent).toContain(`You have Socinus Studio ${version} from the Microsoft Store.`);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Close']);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.check).not.toHaveBeenCalled();
    expect(useUpdatePrefs.getState().lastCheck).toBeNull();
  });

  it('runs no automatic check and stays quiet', async () => {
    await loadUpdateMode();
    expect(startupCheck(Date.UTC(2026, 11, 19))).toBe(false);
    await act(() => checkForUpdates(false));
    expect(useUpdateDialog.getState().phase.kind).toBe('closed');
    expect(api.check).not.toHaveBeenCalled();
  });

  it('shows the Store in Settings › Updates instead of the updater switches', async () => {
    render(<UpdateSettings />);
    await act(() => loadUpdateMode().then(() => undefined));
    expect(screen.getByText('Through the Microsoft Store')).toBeTruthy();
    expect(screen.getByText(/updated by the Microsoft Store/)).toBeTruthy();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Check Now' })).toBeNull();
  });

  it('has the Store texts in German and Polish too', async () => {
    useSettings.setState({ uiLang: 'de' });
    render(<UpdateSettings />);
    await act(() => loadUpdateMode().then(() => undefined));
    expect(screen.getByText('Über den Microsoft Store')).toBeTruthy();
    cleanup();
    useSettings.setState({ uiLang: 'pl' });
    render(<UpdateSettings />);
    expect(screen.getByText('Przez Microsoft Store')).toBeTruthy();
  });
});

describe('Mac App Store edition', () => {
  it('names the store of the platform', () => {
    expect(storeKey('store', 'macos')).toBe('updates.appStore');
    expect(storeKey('storeLabel', 'macos')).toBe('updates.appStoreLabel');
    expect(storeKey('storeHint', 'macos')).toBe('updates.appStoreHint');
    expect(storeKey('storeHint', 'windows')).toBe('updates.storeHint');
    expect(storeKey('store', 'linux')).toBe('updates.snapStore');
    expect(storeKey('storeHint', 'linux')).toBe('updates.snapStoreHint');
  });

  it('has the App Store texts in every language', () => {
    for (const lang of UI_LANGS) {
      for (const key of ['store', 'storeLabel', 'storeHint'] as const) {
        const text = translate(lang, storeKey(key, 'macos'), { version: '1.0.0' });
        expect(text, `${lang} ${key}`).toContain('App Store');
        expect(text).not.toContain('Microsoft');
      }
    }
  });
});

describe('Snap Store edition', () => {
  it('names the Snap Store in the dialog and in Settings, in every language', async () => {
    os.platform = 'linux';
    render(<UpdateDialog />);
    await act(() => checkForUpdates(true));
    expect(screen.getByRole('dialog').textContent).toContain(`You have Socinus Studio ${version} from the Snap Store.`);
    expect(api.check).not.toHaveBeenCalled();
    cleanup();
    render(<UpdateSettings />);
    expect(screen.getByText('Through the Snap Store')).toBeTruthy();
    for (const lang of UI_LANGS) {
      for (const key of ['store', 'storeLabel', 'storeHint'] as const) {
        const text = translate(lang, storeKey(key, 'linux'), { version });
        expect(text, `${lang} ${key}`).toContain('Snap Store');
        expect(text).not.toMatch(/Microsoft|App Store/);
      }
    }
  });
});
