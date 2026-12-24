import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { AutoView, BackupPlan, BackupPreview } from '../../ipc/backup';
import { HISTORY_KEY, loadRecent } from '../../live/verses';
import {
  applySettings,
  autoStatusLine,
  backupErrorKey,
  collectSettings,
  countTotal,
  defaultInclude,
  exportBlocker,
  formatBytes,
  MODULES_PRESELECT_BYTES,
  SETTINGS_EXCLUDED,
  SETTINGS_KEYS,
  needsReload,
  nextAutoAt,
  progressPercent,
  restoreChoices,
  restoreInclude,
  selectionBytes,
  spaceState,
} from './fullBackupModel';

/** Minimal in-memory Storage. */
function memory(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    get length() {
      return m.size;
    },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    dump: () => Object.fromEntries(m),
  };
}

const plan = (over: Partial<BackupPlan> = {}): BackupPlan => ({
  counts: { notes: 3, highlights: 2 },
  userBytes: 10_000,
  sessions: 2,
  slides: 1,
  slidesBytes: 5_000,
  shows: 2,
  showsBytes: 7_000,
  books: [{ title: 'Meine Notizen', kind: 'book', size: 1_000_000 }],
  modules: [{ title: 'BW', kind: 'bible', size: 40_000_000 }],
  targets: [],
  ...over,
});

const preview = (over: Partial<BackupPreview> = {}): BackupPreview => ({
  kind: 'full',
  createdAt: 1,
  appVersion: '0.3.0',
  platform: 'macos',
  counts: { notes: 3 },
  settings: 4,
  sessions: 0,
  slides: 1,
  shows: 0,
  books: [{ title: 'B', kind: 'book', size: 10 }],
  modules: [],
  totalBytes: 100,
  report: null,
  ...over,
});

const auto = (over: Partial<AutoView> = {}): AutoView => ({
  enabled: true,
  folder: '/Volumes/STICK/Backups',
  everyDays: 7,
  onQuit: false,
  keep: 5,
  modules: false,
  hasPassword: false,
  status: { lastAt: null, lastPath: null, lastBytes: null, lastError: null, failedAt: null },
  running: false,
  folderOk: true,
  folderFree: null,
  ...over,
});

describe('settings hand-over', () => {
  it('collects only the app keys', () => {
    const s = memory({ 'sozzini.settings': '{"theme":"dark"}', 'sozzini.layouts': '[]', other: 'x', 'tauri.x': 'y' });
    expect(collectSettings(s)).toEqual({ 'sozzini.settings': '{"theme":"dark"}', 'sozzini.layouts': '[]' });
  });

  it('merge overwrites the backed-up keys and keeps the rest', () => {
    const s = memory({ 'sozzini.settings': 'old', 'sozzini.lastRead': 'keep', other: 'x' });
    expect(applySettings(s, { 'sozzini.settings': 'new', evil: 'no' }, 'merge')).toBe(1);
    expect(s.dump()).toEqual({ 'sozzini.settings': 'new', 'sozzini.lastRead': 'keep', other: 'x' });
  });

  it('replace removes the other app keys but never foreign ones', () => {
    const s = memory({ 'sozzini.settings': 'old', 'sozzini.lastRead': 'gone', 'sozzini.updates': 'mine', other: 'x' });
    applySettings(s, { 'sozzini.settings': 'new', 'sozzini.updates': 'theirs' }, 'replace');
    expect(s.dump()).toEqual({ 'sozzini.settings': 'new', 'sozzini.updates': 'mine', other: 'x' });
  });

  it('the recent verses of the Live Studio travel, those saved under the key of earlier builds too', () => {
    const recent = [{ ranges: [[43_003_016, 43_003_016]] as [number, number][], edition: 'KJV', label: 'John 3:16' }];
    const s = memory({ 'socinus.live.recentVerses': JSON.stringify(recent) });
    expect(loadRecent(s)).toEqual(recent);
    expect(s.dump()).toEqual({ [HISTORY_KEY]: JSON.stringify(recent) });
    expect(collectSettings(s)).toEqual({ [HISTORY_KEY]: JSON.stringify(recent) });
    // Taken over once: a later list is not replaced by an old one.
    s.setItem(HISTORY_KEY, '[]');
    s.setItem('socinus.live.recentVerses', JSON.stringify(recent));
    expect(loadRecent(s)).toEqual([]);
    // Storage that refuses writes: the old list is still shown.
    const full = { ...memory({ 'socinus.live.recentVerses': JSON.stringify(recent) }), setItem: () => { throw new Error('QuotaExceededError'); } };
    expect(loadRecent(full)).toEqual(recent);
  });

  it('knows every local storage key the app uses (travelling or excluded)', () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
    const used = new Set<string>();
    const walk = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) {
          for (const m of readFileSync(p, 'utf8').matchAll(/['"`]((?:sozzini|socinus)\.[A-Za-z0-9_.-]+)['"`]/g)) used.add(m[1] ?? '');
        }
      }
    };
    walk(root);
    // The key of earlier builds, only read to take its value over (`loadRecent`).
    used.delete('socinus.live.recentVerses');
    const unknown = [...used].filter((k) => !SETTINGS_KEYS.includes(k) && !SETTINGS_EXCLUDED.includes(k));
    expect(unknown).toEqual([]);
  });

  it('uses the same key list as the Rust side', () => {
    const rust = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../src-tauri/src/user/fullbackup.rs'), 'utf8');
    const block = rust.slice(rust.indexOf('pub const SETTINGS_KEYS'), rust.indexOf('];', rust.indexOf('pub const SETTINGS_KEYS')));
    expect([...block.matchAll(/"(sozzini\.[^"]+)"/g)].map((m) => m[1])).toEqual([...SETTINGS_KEYS]);
  });
});

describe('sizes and space', () => {
  it('formats bytes per language', () => {
    expect(formatBytes(512, 'en')).toBe('512 B');
    expect(formatBytes(1536, 'en')).toBe('1.5 KB');
    expect(formatBytes(1.2 * 1024 ** 3, 'de')).toBe('1,2 GB');
  });

  it('preselects modules unless they are huge', () => {
    expect(defaultInclude(plan()).modules).toBe(true);
    expect(defaultInclude(plan({ modules: [{ title: 'X', kind: 'bible', size: MODULES_PRESELECT_BYTES + 1 }] })).modules).toBe(false);
    expect(defaultInclude(plan({ modules: [] })).modules).toBe(false);
  });

  it('sums the chosen parts', () => {
    const p = plan();
    const all = { settings: false, sessions: true, slides: true, shows: true, books: true, modules: true };
    expect(selectionBytes(p, all)).toBe(10_000 + 5_000 + 7_000 + 1_000_000 + 40_000_000);
    expect(selectionBytes(p, { ...all, modules: false, books: false })).toBe(22_000);
    expect(selectionBytes(p, { ...all, modules: false, books: false, shows: false })).toBe(15_000);
  });

  it('rates free space against the uncompressed estimate', () => {
    expect(spaceState(null, 100)).toBe('unknown');
    expect(spaceState(10, 100)).toBe('insufficient');
    expect(spaceState(80, 100)).toBe('tight');
    expect(spaceState(500, 100)).toBe('ok');
  });

  it('progress in per cent', () => {
    expect(progressPercent(null)).toBe(0);
    expect(progressPercent({ phase: 'write', done: 50, total: 200 })).toBe(25);
    expect(progressPercent({ phase: 'verify', done: 300, total: 200 })).toBe(100);
  });
});

describe('export and errors', () => {
  it('needs matching passwords', () => {
    expect(exportBlocker('', '')).toBeNull();
    expect(exportBlocker('a', 'b')).toBe('backup.passwordMismatch');
    expect(exportBlocker('a', 'a')).toBeNull();
  });

  it('maps the Rust error codes; a cancel is quiet', () => {
    expect(backupErrorKey('[backup:cancelled]')).toBeNull();
    expect(backupErrorKey('[backup:no-space]')).toBe('fullBackup.error.noSpace');
    expect(backupErrorKey('wrong password or damaged backup')).toBe('fullBackup.error.password');
    expect(backupErrorKey('backup unreadable: damaged or incomplete backup (checksum)')).toBe('fullBackup.error.damaged');
    expect(backupErrorKey('something else')).toBeUndefined();
  });
});

describe('restore choices', () => {
  it('offers only what the backup holds', () => {
    expect(restoreChoices(preview())).toEqual(['settings', 'slides', 'books']);
    expect(restoreInclude(preview())).toEqual({ settings: true, sessions: false, slides: true, shows: false, books: true, modules: false });
    expect(restoreChoices(preview({ shows: 2 }))).toEqual(['settings', 'slides', 'shows', 'books']);
    expect(restoreInclude(preview({ shows: 2 })).shows).toBe(true);
    expect(restoreChoices(preview({ kind: 'data' }))).toEqual([]);
  });

  it('reloads only after a full restore', () => {
    expect(needsReload(preview(), restoreInclude(preview()))).toBe(true);
    expect(needsReload(preview({ kind: 'data' }), restoreInclude(preview()))).toBe(false);
  });

  it('counts entries for the history label', () => {
    expect(countTotal({ notes: 2, highlights: 3 })).toBe(5);
    expect(countTotal(null)).toBe(0);
  });
});

describe('automatic backup status', () => {
  it('schedules by interval', () => {
    expect(nextAutoAt(auto(), 1000)).toBe(1000);
    expect(nextAutoAt(auto({ status: { ...auto().status, lastAt: 0 } }), 1000)).toBe(7 * 86_400_000);
    expect(nextAutoAt(auto({ everyDays: 0 }), 1000)).toBeNull();
    expect(nextAutoAt(auto({ enabled: false }), 1000)).toBeNull();
  });

  it('says what happened last', () => {
    expect(autoStatusLine(auto({ enabled: false })).key).toBe('fullBackup.auto.off');
    expect(autoStatusLine(auto()).key).toBe('fullBackup.auto.never');
    expect(autoStatusLine(auto({ folderOk: false })).key).toBe('fullBackup.auto.folderGone');
    expect(autoStatusLine(auto({ running: true })).key).toBe('fullBackup.auto.running');
    const ok = auto({ status: { lastAt: 5, lastPath: '/x', lastBytes: 1, lastError: null, failedAt: null } });
    expect(autoStatusLine(ok)).toEqual({ key: 'fullBackup.auto.last', vars: { when: 5 } });
    const failed = auto({ status: { lastAt: 5, lastPath: '/x', lastBytes: 1, lastError: 'e', failedAt: 9 } });
    expect(autoStatusLine(failed).key).toBe('fullBackup.auto.failed');
    const damaged = { lastAt: null, lastPath: null, lastBytes: null, lastError: '[backup:config-damaged] autobackup.json', failedAt: 9 };
    expect(autoStatusLine(auto({ enabled: false, folder: null, status: damaged })).key).toBe('fullBackup.auto.damaged');
    expect(autoStatusLine(auto({ status: { ...damaged, lastAt: 10 } })).key).toBe('fullBackup.auto.last');
  });
});
