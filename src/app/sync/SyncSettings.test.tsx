// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined }));
vi.mock('../../ipc/api', async (original) => ({ ...(await original<typeof import('../../ipc/api')>()), listenSyncStatus: async () => () => undefined }));
Object.assign(window, { __TAURI_INTERNALS__: {} });

const { default: SyncSettings } = await import('./SyncSettings');
const { useSettings } = await import('../store');

const UNLINKED = { linked: false, state: 'unlinked', deviceName: '', deviceId: '', encrypted: false, warnings: [] };
const LINKED = {
  linked: true, state: 'synced', error: null, file: '/Users/x/Dropbox/Socinus Sync.sscloud', deviceName: 'Mac', deviceId: 'aaaaaaaaaaaaaaaa',
  encrypted: true, lastSyncAt: 1_796_774_400_000, lastCycleMs: 40, rev: 7, pendingChanges: 2, unplaced: 1, notSynced: 0, refused: 0,
  conflicts: 1, held: 0, readOnly: false, repairOffered: false, rejoin: false, warnings: [], lastForeign: ['iPhone', 1_796_774_300_000],
};

function answer(map: Record<string, unknown>) {
  invoke.mockImplementation(async (cmd: string) => map[cmd]);
}

beforeEach(() => {
  invoke.mockReset();
  useSettings.setState({ uiLang: 'en' });
});
afterEach(cleanup);

describe('Settings › Sync', () => {
  it('creates a file in a detected cloud folder, encrypted by default with the passphrase twice', async () => {
    answer({ sync_status: UNLINKED, sync_targets: [{ name: 'Dropbox', path: '/Users/x/Dropbox', existing: null }], sync_create: LINKED });
    render(<SyncSettings />);
    await act(async () => undefined);
    fireEvent.click(screen.getByText('Create a new sync file'));
    await act(async () => undefined);
    fireEvent.click(screen.getByRole('button', { name: /Dropbox/ }));
    const start = screen.getByRole('button', { name: 'Start syncing' }) as HTMLButtonElement;
    // audit F7: encryption is on from the start, so the passphrase is needed
    expect(screen.getByRole('switch', { name: 'Encrypt the file' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByTestId('sync-plain-choice')).toBeNull();
    expect(start.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Passphrase'), { target: { value: 'eine lange Passphrase' } });
    fireEvent.change(screen.getByLabelText('Repeat passphrase'), { target: { value: 'eine lange Passphras' } });
    expect(screen.getByText('The two entries differ.')).toBeTruthy();
    expect(start.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Repeat passphrase'), { target: { value: 'eine lange Passphrase' } });
    expect(start.disabled).toBe(false);
    await act(async () => void fireEvent.click(start));
    expect(invoke).toHaveBeenCalledWith('sync_create', { folder: '/Users/x/Dropbox', deviceName: expect.any(String), passphrase: 'eine lange Passphrase', plaintext: false });
    expect(await screen.findByText('Synced')).toBeTruthy();
  });

  it('syncs without encryption only when the user turns it off, with a warning', async () => {
    answer({ sync_status: UNLINKED, sync_targets: [{ name: 'Dropbox', path: '/Users/x/Dropbox', existing: null }], sync_create: { ...LINKED, encrypted: false } });
    render(<SyncSettings />);
    await act(async () => undefined);
    fireEvent.click(screen.getByText('Create a new sync file'));
    await act(async () => undefined);
    fireEvent.click(screen.getByRole('button', { name: /Dropbox/ }));
    fireEvent.click(screen.getByRole('switch', { name: 'Encrypt the file' }));
    expect(screen.getByTestId('sync-plain-choice').textContent).toMatch(/anyone who can write to this folder can add or delete entries/);
    expect(screen.queryByLabelText('Passphrase')).toBeNull();
    const start = screen.getByRole('button', { name: 'Start syncing' }) as HTMLButtonElement;
    expect(start.disabled).toBe(false);
    await act(async () => void fireEvent.click(start));
    expect(invoke).toHaveBeenCalledWith('sync_create', { folder: '/Users/x/Dropbox', deviceName: expect.any(String), passphrase: null, plaintext: true });
  });

  it('shows the error when Rust refuses a set without a passphrase or an explicit choice', async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'sync_create') throw 'sync.err.plainNotChosen';
      return ({ sync_status: UNLINKED, sync_targets: [{ name: 'Dropbox', path: '/Users/x/Dropbox', existing: null }] } as Record<string, unknown>)[cmd];
    });
    render(<SyncSettings />);
    await act(async () => undefined);
    fireEvent.click(screen.getByText('Create a new sync file'));
    await act(async () => undefined);
    fireEvent.click(screen.getByRole('button', { name: /Dropbox/ }));
    fireEvent.click(screen.getByRole('switch', { name: 'Encrypt the file' }));
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Start syncing' })));
    expect(screen.getByRole('alert').textContent).toBe('Please enter a passphrase, or choose explicitly to sync without encryption.');
  });

  it('opens an existing file with a preview of the merge', async () => {
    answer({
      sync_status: UNLINKED,
      sync_targets: [{ name: 'iCloud Drive', path: '/Users/x/iCloud', existing: '/Users/x/iCloud/Socinus Sync.sscloud' }],
      sync_inspect: { valid: true, error: null, encrypted: false, devices: ['iPhone'], preview: { toHere: { note: 4 }, toFile: { highlight: 2 }, matched: { tag: 1 } } },
      sync_join: LINKED,
    });
    render(<SyncSettings />);
    await act(async () => undefined);
    fireEvent.click(screen.getByText('Open an existing sync file'));
    await act(async () => undefined);
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /iCloud Drive/ })));
    expect(screen.getByText('4 entries come here, 2 go into the file, 1 already exists on both sides. Nothing is deleted.')).toBeTruthy();
    expect(screen.getByText('Devices in the file: iPhone')).toBeTruthy();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Start syncing' })));
    expect(invoke).toHaveBeenCalledWith('sync_join', { file: '/Users/x/iCloud/Socinus Sync.sscloud', deviceName: expect.any(String), passphrase: null });
  });

  it('shows status, devices and conflicts when linked', async () => {
    answer({
      sync_status: LINKED,
      sync_devices: [
        { id: 'aaaaaaaaaaaaaaaa', name: 'Mac', platform: 'macos', app: 'studio', appVersion: '0.4.0', lastSyncAt: 1, own: true, clockAhead: false },
        { id: 'bbbbbbbbbbbbbbbb', name: 'iPhone', platform: 'ios', app: 'bible', appVersion: '1.1.0', lastSyncAt: 1, own: false, clockAhead: true },
      ],
      sync_conflicts: [{ entity: 'note', id: '3', title: 'Römer 8', createdAt: 1 }],
      sync_conflict_dismiss: true,
    });
    render(<SyncSettings />);
    await act(async () => undefined);
    expect(screen.getByText('Synced')).toBeTruthy();
    expect(screen.getByText('2 changes waiting')).toBeTruthy();
    expect(screen.getByText(/Last change from "iPhone"/)).toBeTruthy();
    expect(screen.getByText('clock ahead')).toBeTruthy();
    expect(screen.getByText('Römer 8')).toBeTruthy();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Keep as a normal entry' })));
    expect(invoke).toHaveBeenCalledWith('sync_conflict_dismiss', { entity: 'note', id: '3' });
  });

  it('warns that an unencrypted set can be changed by anyone who can write the folder', async () => {
    answer({ sync_status: { ...LINKED, encrypted: false }, sync_devices: [], sync_conflicts: [] });
    render(<SyncSettings />);
    await act(async () => undefined);
    expect(screen.getByText(/Anyone who can write to this folder can add or delete entries/)).toBeTruthy();
    expect(screen.getByRole('note').textContent).toMatch(/not encrypted/);
    expect(screen.getByText('not encrypted').className).toContain('warn');
    cleanup();
    answer({ sync_status: LINKED, sync_devices: [], sync_conflicts: [] });
    render(<SyncSettings />);
    await act(async () => undefined);
    expect(screen.queryByText(/Anyone who can write to this folder/)).toBeNull();
    expect(screen.getByText('encrypted').className).not.toContain('warn');
  });

  it('shows conflicted copies that wait or cannot be merged, with the reason', async () => {
    const siblingList = [
      { name: 'Socinus Sync (1).sscloud', state: 'refused', code: 'E_DOWNGRADE' },
      { name: 'Socinus Sync 2.sscloud', state: 'waiting', code: 'E_PLACEHOLDER' },
      { name: 'Socinus Sync-DESKTOP.sscloud', state: 'waiting', code: 'E_TRUNCATED' },
    ];
    answer({ sync_status: { ...LINKED, siblingsWaiting: 2, siblingsRefused: 1, siblingList }, sync_devices: [], sync_conflicts: [] });
    render(<SyncSettings />);
    await act(async () => undefined);
    expect(screen.getByText('2 conflicted copies of the sync file (made by your cloud service) wait to be merged.')).toBeTruthy();
    expect(screen.getByText('1 conflicted copy of the sync file cannot be merged. It stays untouched in the folder until you move or delete it.')).toBeTruthy();
    expect(screen.getByRole('status').className).toContain('warn');
    expect(screen.getByText('Socinus Sync (1).sscloud')).toBeTruthy();
    expect(screen.getByText(/encrypted differently from the sync file \(another passphrase, or only one of the two encrypted\) – not merged as it is; checked again/)).toBeTruthy();
    expect(screen.queryByText(/never merged/)).toBeNull();
    expect(screen.getByText(/only in the cloud; the download is requested/)).toBeTruthy();
    expect(screen.getByText(/incomplete – the cloud service is probably still transferring it/)).toBeTruthy();
  });

  it('lists merged copies whose rename waits, also when no copy waits or is refused', async () => {
    const siblingList = [
      { name: 'Socinus Sync (retiring 0123456789abcdef).sscloud', state: 'retiring', code: 'E_IO' },
      { name: 'Socinus Sync 2.sscloud', state: 'retiring', code: 'E_NAME_TOO_LONG' },
    ];
    answer({ sync_status: { ...LINKED, siblingsWaiting: 0, siblingsRefused: 0, siblingList }, sync_devices: [], sync_conflicts: [] });
    render(<SyncSettings />);
    await act(async () => undefined);
    expect(screen.getByText('Conflicted copies')).toBeTruthy();
    expect(screen.getByText('Socinus Sync (retiring 0123456789abcdef).sscloud')).toBeTruthy();
    expect(screen.getByText(/merged; renamed as soon as the cloud service releases it/)).toBeTruthy();
    expect(screen.getByText(/merged; cannot be renamed because the name of the sync file is too long/)).toBeTruthy();
    expect(screen.getByRole('status').className).not.toContain('warn');
  });

  it('asks before many deletes from another device are applied here', async () => {
    answer({ sync_status: { ...LINKED, heldDeletes: 150 }, sync_devices: [], sync_conflicts: [], sync_resolve_deletes: undefined });
    render(<SyncSettings />);
    await act(async () => undefined);
    expect(screen.getByText(/150 entries were deleted at once on another device/)).toBeTruthy();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Keep them everywhere' })));
    expect(invoke).toHaveBeenCalledWith('sync_resolve_deletes', { apply: false });
  });

  it('shows a failed write and errors of device and conflict actions instead of failing silently', async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'sync_status') return { ...LINKED, state: 'error', error: 'E_WRITE' };
      if (cmd === 'sync_devices') return [{ id: 'bbbbbbbbbbbbbbbb', name: 'iPhone', platform: 'ios', app: 'bible', appVersion: '1.1.0', lastSyncAt: 1, own: false, clockAhead: false }];
      if (cmd === 'sync_conflicts') return [{ entity: 'note', id: '3', title: 'Römer 8', createdAt: 1 }];
      if (cmd === 'confirm_dialog') return true;
      throw 'sync.err.notLinked';
    });
    render(<SyncSettings />);
    await act(async () => undefined);
    expect(screen.getByText(/could not be written/)).toBeTruthy();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Keep as a normal entry' })));
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toContain('Sync is not set up.');
    cleanup();
    render(<SyncSettings />);
    await act(async () => undefined);
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Remove' })));
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toContain('Sync is not set up.');
  });

  it('shows an error instead of an empty page when the status cannot be read', async () => {
    invoke.mockImplementation(async () => {
      throw 'E_DB';
    });
    render(<SyncSettings />);
    await act(async () => undefined);
    expect(screen.getByRole('alert').textContent).toMatch(/E_DB/);
  });

  it('shows a QR code to connect a phone, with the provider and no passphrase or path', async () => {
    const width = 25;
    const modules = Array.from({ length: width * width }, (_, i) => ((i * 7) % 3 === 0 ? '1' : '0')).join('');
    answer({
      sync_status: LINKED,
      sync_devices: [],
      sync_conflicts: [],
      sync_phone_link: { link: 'socinusbible://sync/join?v=1&id=0123456789abcdef0123456789abcdef&name=Socinus%20Sync.sscloud&p=dropbox', provider: 'dropbox', fileName: 'Socinus Sync.sscloud', width, modules },
    });
    render(<SyncSettings />);
    await act(async () => undefined);
    expect(screen.queryByRole('img', { name: 'QR code to connect the phone' })).toBeNull();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /Show QR code/ })));
    expect(invoke.mock.calls.some((c) => c[0] === 'sync_phone_link')).toBe(true);
    const svg = screen.getByRole('img', { name: 'QR code to connect the phone' });
    expect(svg.getAttribute('viewBox')).toBe(`0 0 ${width + 8} ${width + 8}`);
    expect(svg.querySelector('path')?.getAttribute('d')).toMatch(/^M\d+ \d+h\d+v1h-\d+z/);
    expect(screen.getByText(/choose the file "Socinus Sync.sscloud" under Dropbox/)).toBeTruthy();
    // LINKED is encrypted: the passphrase is typed on the phone, it is not in the code
    expect(screen.getByText(/enter the passphrase once on the phone/)).toBeTruthy();
    expect(screen.queryByText(/Android has no iCloud Drive/)).toBeNull();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /Hide QR code/ })));
    expect(screen.queryByRole('img', { name: 'QR code to connect the phone' })).toBeNull();
  });

  it('explains instead of drawing a code when the link cannot be made', async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'sync_phone_link') throw 'sync.err.notLinked';
      return ({ sync_status: LINKED, sync_devices: [], sync_conflicts: [] } as Record<string, unknown>)[cmd];
    });
    render(<SyncSettings />);
    await act(async () => undefined);
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /Show QR code/ })));
    expect(screen.getByText('Sync is not set up.')).toBeTruthy();
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('drops an open QR code when the linked file changes (start over: new file, new syncId)', async () => {
    const width = 21;
    const modules = '1'.repeat(width * width);
    const OLD = { link: 'socinusbible://sync/join?v=1&id=0123456789abcdef0123456789abcdef&p=other', provider: 'other', fileName: null, width, modules };
    answer({ sync_status: LINKED, sync_devices: [], sync_conflicts: [], sync_phone_link: OLD, sync_start_over: { ...LINKED, file: '/Users/x/Dropbox/Socinus Sync 2.sscloud' } });
    vi.spyOn(await import('../confirm'), 'confirmStep').mockResolvedValue(true);
    render(<SyncSettings />);
    await act(async () => undefined);
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /Show QR code/ })));
    expect(screen.getByRole('img', { name: 'QR code to connect the phone' })).toBeTruthy();
    // without a carried name the guide names no file it cannot know
    expect(screen.getByText(/In the file picker, choose this computer's sync file \(ending .sscloud\)\./)).toBeTruthy();
    answer({ sync_status: { ...LINKED, file: '/Users/x/Dropbox/Socinus Sync 2.sscloud' }, sync_devices: [], sync_conflicts: [], sync_start_over: { ...LINKED, file: '/Users/x/Dropbox/Socinus Sync 2.sscloud' } });
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: /Start over/ })));
    await act(async () => undefined);
    expect(screen.queryByRole('img', { name: 'QR code to connect the phone' })).toBeNull();
  });
});
