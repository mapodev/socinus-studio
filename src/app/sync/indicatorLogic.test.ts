import { describe, expect, it } from 'vitest';
import type { SyncStatus } from '../../ipc/api';
import { MAX_ROWS, STUCK_MS, countRows, errorKey, freshEvents, indicatorLevel, indicatorState, noticeEvents } from './indicatorLogic';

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

  it('orders the states: pause, offline, decisions, problems, conflicts, activity', () => {
    expect(indicatorState(status({ userPaused: true, state: 'paused', error: 'E_TIMEOUT', conflicts: 3 }), null, 0)).toBe('paused');
    expect(indicatorState(status({ state: 'waiting', error: 'E_TIMEOUT', conflicts: 3 }), null, 0)).toBe('offline');
    expect(indicatorState(status({ state: 'waiting', error: 'E_TIMEOUT' }), 0, STUCK_MS + 1)).toBe('error');
    expect(indicatorState(status({ held: 2, state: 'key' }), null, 0)).toBe('conflicts');
    expect(indicatorState(status({ state: 'key', conflicts: 1 }), null, 0)).toBe('error');
    expect(indicatorState(status({ conflicts: 1, state: 'syncing' }), null, 0)).toBe('conflicts');
    expect(indicatorState(status({ state: 'syncing' }), null, 0)).toBe('syncing');
    expect(indicatorState(status({ state: 'waiting', error: 'E_TRUNCATED' }), null, 0)).toBe('syncing');
    expect(indicatorState(status({ lastSyncAt: null }), null, 0)).toBe('idle');
    expect(indicatorState(status({}), null, 0)).toBe('upToDate');
    // a pause the user chose is no warning and no notice
    expect(indicatorLevel(status({ userPaused: true, state: 'paused' }), null, 0)).toBe('ok');
    expect(noticeEvents(status({ userPaused: true, state: 'paused' }))).toEqual([]);
  });

  it('turns every code into a readable text key, never the bare code', () => {
    expect(errorKey('E_TIMEOUT', 'waiting')).toBe('sync.code.E_TIMEOUT');
    expect(errorKey('E_MOVED', 'syncing')).toBe('sync.code.E_MOVED');
    expect(errorKey('E_HEADER', 'waiting')).toBe('sync.state.waiting');
    expect(errorKey('E_SOMETHING', 'synced')).toBe('syncInd.err.other');
    expect(errorKey('E_SOMETHING', 'paused')).toBe('syncInd.err.other');
  });

  it('bounds and sanitises the per-entity counts', () => {
    const many: [string, number][] = Array.from({ length: 1000 }, (_, i) => [`x${i}`, 1]);
    many.push(['note', 5], ['bookmark', 2], ['highlight', -4], ['tag', Number.NaN], ['folder', 0]);
    const r = countRows([['note', 5], ['bookmark', 2], ...many.slice(0, 150)]);
    expect(r.rows[0]).toEqual({ key: 'syncEnt.other', n: 150 });
    expect(r.rows.map((x) => x.key)).toEqual(['syncEnt.other', 'syncEnt.note', 'syncEnt.bookmark']);
    expect(r.total).toBe(157);
    const all = countRows(['note', 'bookmark', 'highlight', 'tag', 'folder', 'collection', 'planDay', 'prayerItem', 'drillCard', 'document'].map((e, i) => [e, 10 - i] as [string, number]));
    expect(all.rows.length).toBe(MAX_ROWS);
    expect(all.rest).toBe(2 + 1);
    expect(countRows(null)).toEqual({ rows: [], rest: 0, total: 0 });
    expect(countRows([['note', -1], ['tag', Number.NaN]] as [string, number][])).toEqual({ rows: [], rest: 0, total: 0 });
    // a hostile list is read only up to 200 entries
    expect(countRows(Array.from({ length: 10_000 }, () => ['note', 1] as [string, number])).total).toBe(200);
  });
});

describe('entity labels', () => {
  it('name every entity of the sync catalogue in German, English and Polish', async () => {
    const { readFileSync } = await import('node:fs');
    const { dictionaries } = await import('../i18n');
    await import('./indicatorTexts');
    const { ENTITY_LABELS } = await import('./indicatorLogic');
    const cat = JSON.parse(readFileSync('docs/sync/catalogue.json', 'utf8')) as { entities: Record<string, unknown> };
    const labels: readonly string[] = ENTITY_LABELS;
    for (const e of Object.keys(cat.entities)) {
      expect(labels, e).toContain(e);
      for (const lang of ['de', 'en', 'pl'] as const) expect(dictionaries()[lang][`syncEnt.${e}`], `${lang} ${e}`).toBeTruthy();
    }
    expect(countRows([['xrefChain', 2], ['xrefChainItem', 5]]).rows.map((r) => r.key)).toEqual(['syncEnt.xrefChainItem', 'syncEnt.xrefChain']);
  });
});
