import { describe, expect, it } from 'vitest';
import { conflictKeys, defaultDeviceName, errorKey, fileName, folderOf, needsAttention, passphraseProblem, previewTotals, providerOf } from './logic';
import type { SyncStatus } from '../../ipc/api';

const status = (over: Partial<SyncStatus>): SyncStatus => ({
  linked: true, state: 'synced', error: null, file: null, deviceName: 'Mac', deviceId: '0123456789abcdef', encrypted: false, lastSyncAt: null,
  lastCycleMs: null, rev: 0, pendingChanges: 0, unplaced: 0, notSynced: 0, refused: 0, conflicts: 0, held: 0, heldDeletes: 0, readOnly: false,
  repairOffered: false, rejoin: false, warnings: [], lastForeign: null, ...over,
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
    expect(needsAttention(status({ heldDeletes: 150 }))).toBe(true);
    expect(needsAttention(status({ held: 3 }))).toBe(true);
    expect(needsAttention(status({ repairOffered: true }))).toBe(true);
    expect(needsAttention(status({ rejoin: true }))).toBe(true);
  });

  it('maps command errors to texts', () => {
    expect(errorKey('sync.err.exists')).toEqual({ key: 'sync.err.exists', code: 'sync.err.exists' });
    expect(errorKey('E_WRONG_KEY').key).toBe('sync.err.wrongKey');
    expect(errorKey(new Error('E_FORMAT'))).toEqual({ key: 'sync.err.generic', code: 'E_FORMAT' });
  });

  it('splits paths and marks conflicts', () => {
    expect(fileName('/Users/x/Dropbox/Socinus Sync.sscloud')).toBe('Socinus Sync.sscloud');
    expect(folderOf('C:\\Users\\x\\OneDrive\\Socinus Sync.sscloud')).toBe('C:\\Users\\x\\OneDrive');
    expect(conflictKeys([{ entity: 'document', id: '7', title: '', createdAt: 0 }]).has('document:7')).toBe(true);
    expect(defaultDeviceName('MacIntel')).toBe('Mac');
    expect(defaultDeviceName('Win32')).toBe('Windows PC');
  });
});
