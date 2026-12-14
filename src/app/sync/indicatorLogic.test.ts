import { describe, expect, it } from 'vitest';
import type { SyncStatus } from '../../ipc/api';
import { STUCK_MS, freshEvents, indicatorLevel, noticeEvents } from './indicatorLogic';

const status = (p: Partial<SyncStatus>): SyncStatus =>
  ({
    linked: true, state: 'synced', error: null, file: '/x/Socinus Sync.sscloud', deviceName: 'Mac', deviceId: '0123456789abcdef', encrypted: false,
    lastSyncAt: 1, lastCycleMs: 1, rev: 1, pendingChanges: 0, unplaced: 0, notSynced: 0, refused: 0, conflicts: 0, held: 0, heldDeletes: 0,
    readOnly: false, repairOffered: false, rejoin: false, warnings: [], lastForeign: null, siblingsWaiting: 0, siblingsRefused: 0, siblingList: [],
    ...p,
  }) as SyncStatus;

describe('sync indicator', () => {
  it('stays hidden when not linked and warns when the user is needed', () => {
    expect(indicatorLevel(null, null, 0)).toBe('hidden');
    expect(indicatorLevel(status({ linked: false, state: 'unlinked' }), null, 0)).toBe('hidden');
    expect(indicatorLevel(status({}), null, 0)).toBe('ok');
    expect(indicatorLevel(status({ state: 'syncing' }), null, 0)).toBe('busy');
    expect(indicatorLevel(status({ state: 'paused', error: 'E_VERIFY' }), null, 0)).toBe('warn');
    expect(indicatorLevel(status({ heldDeletes: 30 }), null, 0)).toBe('warn');
  });

  it('warns once waiting or failing lasts longer than ten minutes', () => {
    const w = status({ state: 'waiting', error: 'E_TIMEOUT' });
    expect(indicatorLevel(w, 1000, 1000 + STUCK_MS - 1)).toBe('ok');
    expect(indicatorLevel(w, 1000, 1000 + STUCK_MS + 1)).toBe('warn');
  });

  it('notifies each event once while it lasts', () => {
    expect(noticeEvents(status({ heldDeletes: 3, error: 'E_VERIFY', state: 'paused' }))).toEqual(['heldDeletes', 'verify', 'paused']);
    let r = freshEvents(new Set(), status({ heldDeletes: 3 }));
    expect(r.fresh).toEqual(['heldDeletes']);
    r = freshEvents(r.seen, status({ heldDeletes: 3, state: 'removed' }));
    expect(r.fresh).toEqual(['removed']);
    r = freshEvents(r.seen, status({}));
    expect(r.fresh).toEqual([]);
    expect(freshEvents(r.seen, status({ heldDeletes: 1 })).fresh).toEqual(['heldDeletes']);
  });
});
