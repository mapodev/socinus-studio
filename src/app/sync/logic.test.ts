import { describe, expect, it } from 'vitest';
import { conflictKeys, copyReason, defaultDeviceName, errorKey, fileName, folderOf, needsAttention, passphraseProblem, previewTotals, providerOf, qrPath, QR_QUIET } from './logic';
import type { SyncStatus } from '../../ipc/api';

const status = (over: Partial<SyncStatus>): SyncStatus => ({
  linked: true, state: 'synced', error: null, file: null, deviceName: 'Mac', deviceId: '0123456789abcdef', encrypted: false, lastSyncAt: null,
  lastCycleMs: null, rev: 0, pendingChanges: 0, unplaced: 0, notSynced: 0, refused: 0, conflicts: 0, held: 0, heldDeletes: 0, readOnly: false,
  repairOffered: false, rejoin: false, warnings: [], lastForeign: null, siblingsWaiting: 0, siblingsRefused: 0, siblingList: [], ...over,
});

describe('sync settings logic', () => {
  it('applies the passphrase rule of the spec (§10.1)', () => {
    expect(passphraseProblem('kurz', 'kurz')).toBe('short');
    expect(passphraseProblem('aaaaaaaaaaaa', 'aaaaaaaaaaaa')).toBe('repeat');
    expect(passphraseProblem('lange Passphrase', 'lange Passphrasf')).toBe('mismatch');
    expect(passphraseProblem('lange Passphrase', 'lange Passphrase')).toBeNull();
    // NFC: a decomposed umlaut counts as one character
    expect(passphraseProblem('Gru\u0308ße1234', 'Gru\u0308ße1234')).toBe('short');
    expect(passphraseProblem('x'.repeat(257) + 'y', 'x')).toBe('long');
  });

  it('names the provider of detected cloud folders', () => {
    expect(providerOf('Dropbox')).toBe('dropbox');
    expect(providerOf('OneDrive')).toBe('onedrive');
    expect(providerOf('iCloud Drive')).toBe('icloud');
    expect(providerOf('Google Drive')).toBe('gdrive');
    expect(providerOf('Nextcloud')).toBe('nextcloud');
    expect(providerOf('Box')).toBeNull();
  });

  it('sums the join preview', () => {
    expect(previewTotals({ toHere: { note: 2, highlight: 3 }, toFile: { bookmark: 1 }, matched: {} })).toEqual({ toHere: 5, toFile: 1, matched: 0 });
    expect(previewTotals(null)).toEqual({ toHere: 0, toFile: 0, matched: 0 });
  });

  it('flags states that need the user', () => {
    expect(needsAttention(status({}))).toBe(false);
    expect(needsAttention(status({ state: 'waiting' }))).toBe(false);
    expect(needsAttention(status({ state: 'key' }))).toBe(true);
    expect(needsAttention(status({ state: 'paused' }))).toBe(true);
    expect(needsAttention(status({ heldDeletes: 150 }))).toBe(true);
    expect(needsAttention(status({ held: 3 }))).toBe(true);
    expect(needsAttention(status({ repairOffered: true }))).toBe(true);
    expect(needsAttention(status({ rejoin: true }))).toBe(true);
    expect(needsAttention(status({ siblingsWaiting: 2 }))).toBe(false);
    expect(needsAttention(status({ siblingsRefused: 1 }))).toBe(true);
  });

  it('names why a conflicted copy is not merged yet', () => {
    const c = (state: 'waiting' | 'refused' | 'retiring', code: string | null) => copyReason({ name: 'x', state, code });
    expect(c('waiting', null)).toBe('queued');
    expect(c('waiting', 'E_TRUNCATED')).toBe('incomplete');
    expect(c('refused', 'E_TRUNCATED')).toBe('damaged');
    expect(c('refused', 'E_MAGIC')).toBe('damaged');
    expect(c('waiting', 'E_TIMEOUT')).toBe('locked');
    expect(c('waiting', 'E_PLACEHOLDER')).toBe('online');
    expect(c('refused', 'E_DOWNGRADE')).toBe('encryption');
    expect(c('refused', 'E_OTHER_SET')).toBe('otherSet');
    expect(c('retiring', 'E_IO')).toBe('retiring');
    expect(c('retiring', 'E_NAME_TOO_LONG')).toBe('nameTooLong');
  });

  it('maps command errors to texts', () => {
    expect(errorKey('sync.err.exists')).toEqual({ key: 'sync.err.exists', code: 'sync.err.exists' });
    expect(errorKey('E_WRONG_KEY').key).toBe('sync.err.wrongKey');
    expect(errorKey('E_DOWNGRADE').key).toBe('sync.err.downgrade');
    expect(errorKey(new Error('E_FORMAT'))).toEqual({ key: 'sync.err.generic', code: 'E_FORMAT' });
  });

  it('splits paths and marks conflicts', () => {
    expect(fileName('/Users/x/Dropbox/Socinus Sync.sscloud')).toBe('Socinus Sync.sscloud');
    expect(folderOf('C:\\Users\\x\\OneDrive\\Socinus Sync.sscloud')).toBe('C:\\Users\\x\\OneDrive');
    expect(conflictKeys([{ entity: 'document', id: '7', title: '', createdAt: 0 }]).has('document:7')).toBe(true);
    expect(defaultDeviceName('MacIntel')).toBe('Mac');
    expect(defaultDeviceName('Win32')).toBe('Windows PC');
  });

  it('draws the dark modules of a QR code as row runs inside the quiet zone', () => {
    const w = 21;
    const row0 = '1111111' + '0'.repeat(7) + '1111111';
    const modules = row0 + '0'.repeat(w * w - w - 2) + '11';
    const d = qrPath(w, modules);
    const q = QR_QUIET;
    expect(d).toBe(`M${q} ${q}h7v1h-7zM${q + 14} ${q}h7v1h-7zM${q + 19} ${q + 20}h2v1h-2z`);
    // a matrix of the wrong size or with other characters draws nothing
    expect(qrPath(w, modules.slice(1))).toBe('');
    expect(qrPath(20, '1'.repeat(400))).toBe('');
    expect(qrPath(w, modules.slice(0, -1) + 'x')).toBe('');
  });
});
