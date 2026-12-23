/**
 * Pure logic of the backup dialog (FEATURES F19): which local storage keys travel, sizes and free
 * space, the export/restore choices, progress, and the error codes of the Rust side.
 */
import type { ImportMode } from '../../ipc/api';
import type { AutoView, BackupInclude, BackupPlan, BackupPreview, BackupProgress, BackupTarget } from '../../ipc/backup';

/** Namespace of the app's local storage keys. */
export const SETTINGS_PREFIX = 'sozzini.';
/**
 * The local storage keys that travel in a full backup (same list as `SETTINGS_KEYS` in
 * `src-tauri/src/user/fullbackup.rs`; tests keep both and the keys the app uses in step).
 * Machine-specific state stays out: see `SETTINGS_EXCLUDED`.
 */
export const SETTINGS_KEYS: readonly string[] = [
  'sozzini.settings',
  'sozzini.layouts',
  'sozzini.layout.current',
  'sozzini.lastRead',
  'sozzini.speech',
  'sozzini.markColor',
  'sozzini.markStyle',
  'sozzini.links',
  'sozzini.copyverses',
  'sozzini.slides',
  'sozzini.search.history',
  'sozzini.recent.works',
  'sozzini.palette.recent',
  'sozzini.guide.sections',
  'sozzini.contextRail',
  'sozzini.focusReading',
  'sozzini.cite',
  'sozzini.hintsDone',
  'sozzini.forumCard',
  'sozzini.bookmarks.sort',
  'sozzini.readingProgress',
  // Live Studio: hotkeys (package L) and own templates (package N).
  'sozzini.live.hotkeys',
  'sozzini.live.templates',
  // Live Studio: the verses shown last (references only).
  'sozzini.live.recentVerses',
  // Audiobooks (AB3): skip lengths and how imports keep their files.
  'sozzini.audiobooks',
];
/**
 * App keys that never travel (update check state, the one-time report and forum hints, the first
 * start with the forum feature, the dismissed sync place offer and the teleprompter's run state —
 * mirror and speed fit this machine's prompter glass, the deck link this machine's slides — and
 * the Live Studio's camera choices, device ids of this machine, its follow switches, the
 * operator's per computer, the one-time rights hint for streaming from own books, its dock
 * layout, which fits this computer's screen, and the destinations it turned off for a stopped
 * output, which this computer's next Live Studio turns on again).
 */
export const SETTINGS_EXCLUDED: readonly string[] = [
  'sozzini.updates',
  'sozzini.reportHint',
  'sozzini.forumHint',
  'sozzini.forumSince',
  'sozzini.sync.placeOfferDismissed',
  'sozzini.prompter',
  'sozzini.live.camera',
  'sozzini.live.cameras',
  'sozzini.live.follow',
  'sozzini.live.bookRightsHint',
  'sozzini.live.layout',
  'sozzini.live.turnedOffForHalt',
];

const settingKey = (key: string | null | undefined): key is string => !!key && SETTINGS_KEYS.includes(key);
/** Larger single values stay out (nothing the app writes comes close). */
export const MAX_SETTING_CHARS = 4 * 1024 * 1024;
/** Above this, imported modules are not preselected (they can be large). */
export const MODULES_PRESELECT_BYTES = 1024 * 1024 * 1024;

type KeyStore = Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'>;

/** The app's settings, layouts and the other keys of `SETTINGS_KEYS` of this profile. */
export function collectSettings(storage: KeyStore): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!settingKey(key)) continue;
    const value = storage.getItem(key);
    if (value != null && value.length <= MAX_SETTING_CHARS) out[key] = value;
  }
  return out;
}

/**
 * Writes restored settings. `merge` overwrites only the keys the backup has; `replace` also removes
 * the other travelling keys afterwards (new values first, so an interruption never leaves the app
 * without settings). Keys outside `SETTINGS_KEYS` are never touched. Returns how many were written.
 */
export function applySettings(storage: KeyStore, settings: Record<string, string>, mode: ImportMode): number {
  let n = 0;
  for (const [key, value] of Object.entries(settings)) {
    if (!settingKey(key) || typeof value !== 'string') continue;
    storage.setItem(key, value);
    n++;
  }
  if (mode === 'replace') {
    const old: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (settingKey(key) && !(key in settings)) old.push(key);
    }
    for (const key of old) storage.removeItem(key);
  }
  return n;
}

/** Bytes for people ("850 KB", "1,2 GB"), in the UI language's number format. */
export function formatBytes(n: number, lang: string): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = Math.max(0, n);
  let u = 0;
  while (v >= 1000 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  const digits = u === 0 || v >= 100 ? 0 : 1;
  return `${new Intl.NumberFormat(lang, { maximumFractionDigits: digits, minimumFractionDigits: 0 }).format(v)} ${units[u]}`;
}

const sum = (items: { size: number }[]) => items.reduce((a, b) => a + b.size, 0);

/** Sizes of the parts of a full backup (before compression). */
export function partBytes(plan: BackupPlan): { books: number; modules: number; slides: number; shows: number; user: number } {
  return { books: sum(plan.books), modules: sum(plan.modules), slides: plan.slidesBytes, shows: plan.showsBytes, user: plan.userBytes };
}

/** What is preselected: everything, imported modules only while they are not huge. */
export function defaultInclude(plan: BackupPlan): BackupInclude {
  const modules = plan.modules.length > 0 && sum(plan.modules) <= MODULES_PRESELECT_BYTES;
  return { settings: true, sessions: true, slides: true, shows: true, books: true, modules };
}

/** Estimated size of a full backup with this choice (upper bound: before compression). */
export function selectionBytes(plan: BackupPlan, inc: BackupInclude): number {
  const p = partBytes(plan);
  return p.user + (inc.slides ? p.slides : 0) + (inc.shows ? p.shows : 0) + (inc.books ? p.books : 0) + (inc.modules ? p.modules : 0) + (inc.settings ? 64 * 1024 : 0);
}

export type SpaceState = 'ok' | 'tight' | 'insufficient' | 'unknown';

/**
 * Free space against the estimate. The file is compressed (often to half), so only clearly too
 * little space is "insufficient"; less than the uncompressed size is "tight".
 */
export function spaceState(free: number | null | undefined, needed: number): SpaceState {
  if (free == null) return 'unknown';
  if (free < needed / 3) return 'insufficient';
  if (free < needed * 1.1) return 'tight';
  return 'ok';
}

/** 0–100 for the progress bar. */
export function progressPercent(p: BackupProgress | null): number {
  if (!p || p.total <= 0) return 0;
  return Math.min(100, Math.round((p.done / p.total) * 100));
}

/** Why the export cannot start yet (text key), or `null`. */
export function exportBlocker(password: string, repeat: string): string | null {
  return password && password !== repeat ? 'backup.passwordMismatch' : null;
}

/** Error codes of the Rust side (`[backup:…]`): text key, `null` for a quiet cancel, `undefined` if unknown. */
export function backupErrorKey(err: unknown): string | null | undefined {
  const s = String(err);
  if (s.includes('[backup:cancelled]')) return null;
  if (s.includes('[backup:no-space]')) return 'fullBackup.error.noSpace';
  if (s.includes('[backup:file-too-large]')) return 'fullBackup.error.tooLarge';
  if (s.includes('[backup:busy]')) return 'fullBackup.error.busy';
  if (s.includes('[backup:folder-missing]')) return 'fullBackup.error.folderMissing';
  if (s.includes('wrong password or damaged backup')) return 'fullBackup.error.password';
  if (s.includes('damaged or incomplete backup')) return 'fullBackup.error.damaged';
  if (s.includes('newer version of Socinus Studio')) return 'fullBackup.error.newer';
  return undefined;
}

/** Whether `path` lies in one of the offered cloud folders (a password is advisable there). */
export function inCloud(path: string | null | undefined, targets: readonly BackupTarget[]): boolean {
  if (!path) return false;
  return targets.some((x) => x.kind === 'cloud' && (path === x.path || path.startsWith(`${x.path}/`) || path.startsWith(`${x.path}\\`)));
}

/** Which parts of a backup can be chosen when restoring (only those it holds). */
export function restoreChoices(p: BackupPreview): (keyof BackupInclude)[] {
  if (p.kind !== 'full') return [];
  const out: (keyof BackupInclude)[] = [];
  if (p.settings > 0) out.push('settings');
  if (p.sessions > 0) out.push('sessions');
  if (p.slides > 0) out.push('slides');
  if (p.shows > 0) out.push('shows');
  if (p.books.length > 0) out.push('books');
  if (p.modules.length > 0) out.push('modules');
  return out;
}

/** Everything a backup holds is restored unless the user unticks it. */
export function restoreInclude(p: BackupPreview): BackupInclude {
  const has = new Set(restoreChoices(p));
  return { settings: has.has('settings'), sessions: has.has('sessions'), slides: has.has('slides'), shows: has.has('shows'), books: has.has('books'), modules: has.has('modules') };
}

/** Whether a restore needs the window to reload (settings, layouts, modules are read at start; shows only by the Live Studio, which lists them itself). */
export function needsReload(p: BackupPreview, inc: BackupInclude): boolean {
  return p.kind === 'full' && (inc.settings || inc.sessions || inc.books || inc.modules || inc.slides);
}

/** Total of user data entries (for the history label). */
export function countTotal(counts: Record<string, number> | null | undefined): number {
  return Object.values(counts ?? {}).reduce((a, b) => a + (typeof b === 'number' ? b : 0), 0);
}

/** When the next automatic backup is due (ms), `null` if none is scheduled by time. */
export function nextAutoAt(v: AutoView, now: number): number | null {
  if (!v.enabled || !v.folder || v.everyDays <= 0) return null;
  if (v.status.lastAt == null) return now;
  return v.status.lastAt + v.everyDays * 86_400_000;
}

/** Status line of the automatic backup: text key and values. */
export function autoStatusLine(v: AutoView): { key: string; vars?: Record<string, string | number> } {
  if (v.running) return { key: 'fullBackup.auto.running' };
  // `autobackup.json` was damaged and reset (kept aside): shown until the next backup succeeds
  const failedLast = !!v.status.failedAt && (v.status.lastAt == null || v.status.failedAt > v.status.lastAt);
  if (failedLast && v.status.lastError?.includes('[backup:config-damaged]')) return { key: 'fullBackup.auto.damaged' };
  if (!v.enabled || !v.folder) return { key: 'fullBackup.auto.off' };
  if (!v.folderOk) return { key: 'fullBackup.auto.folderGone' };
  if (v.status.lastError && v.status.failedAt && (v.status.lastAt == null || v.status.failedAt > v.status.lastAt)) {
    return { key: v.status.lastError.includes('[backup:quit-timeout]') ? 'fullBackup.auto.quitTimeout' : 'fullBackup.auto.failed' };
  }
  if (v.status.lastAt == null) return { key: 'fullBackup.auto.never' };
  return { key: 'fullBackup.auto.last', vars: { when: v.status.lastAt } };
}
