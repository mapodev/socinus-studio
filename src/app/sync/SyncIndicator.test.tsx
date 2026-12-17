// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncStatus } from '../../ipc/api';

const invoke = vi.fn();
let pushStatus: ((s: SyncStatus) => void) | null = null;
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined }));
vi.mock('../../ipc/api', async (original) => ({
  ...(await original<typeof import('../../ipc/api')>()),
  listenSyncStatus: async (cb: (s: SyncStatus) => void) => {
    pushStatus = cb;
    return () => undefined;
  },
}));
Object.assign(window, { __TAURI_INTERNALS__: {} });

const { Indicator } = await import('./SyncIndicator');
const { useSettings } = await import('../store');
const { useUi } = await import('../ui');

const NOW = Date.now();
const base = (p: Partial<SyncStatus> = {}): SyncStatus =>
  ({
    linked: true, state: 'synced', error: null, file: '/x/Socinus Sync.sscloud', deviceName: 'Mac', deviceId: '0123456789abcdef', encrypted: false,
    lastSyncAt: NOW - 60_000, lastCycleMs: 40, rev: 3, pendingChanges: 0, unplaced: 0, notSynced: 0, refused: 0, conflicts: 0, held: 0, heldDeletes: 0,
    readOnly: false, repairOffered: false, rejoin: false, warnings: [], lastForeign: null, siblingsWaiting: 0, siblingsRefused: 0, siblingList: [],
    consecutiveFailures: 0, userPaused: false, nextRetryAt: null,
    lastRun: { at: NOW - 60_000, ms: 42, error: null, wrote: true, sent: [['note', 2], ['bookmark', 1]], received: [['highlight', 5], ['evil<script>', 3]] },
    ...p,
  }) as SyncStatus;

function answer(status: SyncStatus, extra: Record<string, unknown> = {}) {
  invoke.mockImplementation(async (cmd: string) => (cmd === 'sync_status' ? status : extra[cmd]));
}

async function show(status: SyncStatus, lang: 'de' | 'en' | 'pl' = 'en') {
  useSettings.setState({ uiLang: lang });
  answer(status);
  render(<Indicator />);
  await act(async () => undefined);
}

beforeEach(() => {
  invoke.mockReset();
  pushStatus = null;
});
afterEach(cleanup);

describe('sync status indicator', () => {
  it('is hidden while sync is not set up', async () => {
    await show(base({ linked: false, state: 'unlinked' }));
    expect(screen.queryByTestId('sync-indicator')).toBeNull();
  });

  it('shows each state with an icon and a text, not colour alone (EN)', async () => {
    const cases: [Partial<SyncStatus>, string, RegExp][] = [
      [{}, 'upToDate', /^Synced \d/],
      [{ lastSyncAt: null, lastRun: null }, 'idle', /^Sync ready$/],
      [{ state: 'syncing' }, 'syncing', /^Syncing…$/],
      [{ state: 'waiting', error: 'E_TIMEOUT' }, 'offline', /^Offline$/],
      [{ state: 'missing', error: 'E_MISSING' }, 'offline', /^Offline$/],
      [{ state: 'key', error: 'E_WRONG_KEY' }, 'error', /^Sync problem$/],
      [{ conflicts: 2, heldDeletes: 1 }, 'conflicts', /^3 to check$/],
      [{ userPaused: true, state: 'paused' }, 'paused', /^Paused$/],
    ];
    for (const [p, state, text] of cases) {
      await show(base(p));
      const ind = screen.getByTestId('sync-indicator');
      expect(ind.dataset.state).toBe(state);
      expect(ind.querySelector('svg')).toBeTruthy();
      expect(ind.querySelector('.sync-ind-text')?.textContent).toMatch(text);
      cleanup();
    }
  });

  it('announces state changes politely', async () => {
    await show(base());
    const live = screen.getByRole('status');
    expect(live.getAttribute('aria-live')).toBe('polite');
    expect(live.textContent).toMatch(/^Sync: Synced/);
    await act(async () => pushStatus?.(base({ state: 'waiting', error: 'E_IO' })));
    expect(screen.getByRole('status').textContent).toBe('Sync: Offline');
    expect(screen.getByTestId('sync-indicator').dataset.state).toBe('offline');
  });

  it('opens the details with the last run, counts per entity and a readable error', async () => {
    await show(base({ state: 'waiting', error: 'E_TIMEOUT', consecutiveFailures: 3, nextRetryAt: NOW + 60_000, pendingChanges: 4 }));
    const btn = screen.getByRole('button', { name: /^Sync: Offline/ });
    expect(btn.getAttribute('aria-haspopup')).toBe('dialog');
    fireEvent.click(btn);
    const d = screen.getByRole('dialog', { name: 'Sync' });
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    expect(btn.getAttribute('aria-controls')).toBe(d.id);
    expect(screen.getByTestId('sync-details-state').textContent).toBe('The folder does not answer.');
    expect(d.textContent).toContain('3 failed attempts in a row');
    expect(d.textContent).toMatch(/Next attempt at \d/);
    expect(d.textContent).toContain('4 changes waiting to be sent');
    expect(screen.getByTestId('sync-last-run').textContent).toMatch(/42 ms\. File written\./);
    const sent = screen.getByTestId('sync-sent');
    expect(sent.textContent).toContain('Sent (3)');
    expect(sent.textContent).toContain('Notes2');
    expect(sent.textContent).toContain('Bookmarks1');
    const rec = screen.getByTestId('sync-received');
    expect(rec.textContent).toContain('Highlights5');
    // a name no catalogue knows is shown as "Other", never as given
    expect(rec.textContent).toContain('Other3');
    expect(rec.textContent).not.toContain('script');
    expect(d.textContent).not.toMatch(/E_[A-Z]/);
    // Escape closes and gives the focus back
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(btn);
  });

  it('warns in the details about a set without encryption (audit F7)', async () => {
    await show(base({ encrypted: false }));
    fireEvent.click(screen.getByRole('button', { name: /^Sync: / }));
    expect(screen.getByTestId('sync-plain').textContent?.trim()).toBe('Not encrypted: anyone who can write to the sync folder can change entries.');
    cleanup();
    await show(base({ encrypted: true }));
    fireEvent.click(screen.getByRole('button', { name: /^Sync: / }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.queryByTestId('sync-plain')).toBeNull();
  });

  it('runs "Sync now", pauses and resumes, and links to the settings', async () => {
    const paused = base({ userPaused: true, state: 'paused' });
    await show(base());
    invoke.mockImplementation(async (cmd: string) => (cmd === 'sync_pause' ? paused : undefined));
    fireEvent.click(screen.getByRole('button', { name: /^Sync: / }));
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Sync now' })));
    expect(invoke).toHaveBeenCalledWith('sync_now');
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Pause' })));
    expect(invoke).toHaveBeenCalledWith('sync_pause', { paused: true });
    expect(screen.getByTestId('sync-indicator').dataset.state).toBe('paused');
    expect(screen.getByTestId('sync-details-state').textContent).toBe('Sync is paused. Changes are kept and synced when you resume.');
    expect((screen.getByRole('button', { name: 'Sync now' }) as HTMLButtonElement).disabled).toBe(true);
    const resume = screen.getByRole('button', { name: 'Resume' });
    expect(resume.getAttribute('aria-pressed')).toBe('true');
    invoke.mockImplementation(async (cmd: string) => (cmd === 'sync_pause' ? base({ state: 'syncing' }) : undefined));
    await act(async () => void fireEvent.click(resume));
    expect(invoke).toHaveBeenCalledWith('sync_pause', { paused: false });
    const open = vi.fn();
    useUi.setState({ openSettings: open } as never);
    fireEvent.click(screen.getByRole('button', { name: 'Sync settings …' }));
    expect(open).toHaveBeenCalledWith('sync');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('speaks German and Polish', async () => {
    await show(base({ state: 'waiting', error: 'E_IO' }), 'de');
    expect(screen.getByTestId('sync-indicator').querySelector('.sync-ind-text')?.textContent).toBe('Keine Verbindung');
    fireEvent.click(screen.getByRole('button', { name: /^Abgleich: Keine Verbindung/ }));
    expect(screen.getByRole('dialog', { name: 'Abgleich' })).toBeTruthy();
    expect(screen.getByTestId('sync-details-state').textContent).toBe('Auf die Datei kann gerade nicht zugegriffen werden.');
    expect(screen.getByTestId('sync-sent').textContent).toContain('Notizen2');
    expect(screen.getByRole('button', { name: 'Anhalten' })).toBeTruthy();
    cleanup();
    await show(base({ conflicts: 4 }), 'pl');
    expect(screen.getByTestId('sync-indicator').querySelector('.sync-ind-text')?.textContent).toBe('Do sprawdzenia: 4');
    fireEvent.click(screen.getByRole('button', { name: /^Synchronizacja: / }));
    expect(screen.getByRole('dialog', { name: 'Synchronizacja' })).toBeTruthy();
    expect(screen.getByTestId('sync-received').textContent).toContain('Zaznaczenia5');
    expect(screen.getByRole('button', { name: 'Wstrzymaj' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Synchronizuj teraz' })).toBeTruthy();
  });

  it('a user pause raises no warning notice, a pause after failures does', async () => {
    const notices: string[] = [];
    useUi.setState({ showNotice: (n: { text: string }) => void notices.push(n.text) } as never);
    await show(base({ userPaused: true, state: 'paused' }));
    expect(notices).toEqual([]);
    cleanup();
    await show(base({ state: 'paused', error: 'E_WRITE' }));
    expect(notices).toEqual(['Sync is paused. The file could not be written.']);
  });
});
