/**
 * Rules of the update check (V030-PLAN §14): versions, the daily rhythm and "Skip this version".
 * Pure functions; the dialog and the startup check use them.
 */

/** At most one automatic check per day. */
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

interface Parsed {
  core: number[];
  pre: string[] | null;
}

function parse(v: string): Parsed | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(v.trim());
  if (!m) return null;
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : null };
}

/**
 * SemVer order: < 0 if `a` is older than `b`, 0 if equal, > 0 if newer. A pre-release is older than
 * its release (0.3.0-rc.1 < 0.3.0); numeric identifiers compare as numbers. Unparsable versions
 * count as equal (never offered as an update).
 */
export function compareVersions(a: string, b: string): number {
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 3; i++) {
    const d = x.core[i]! - y.core[i]!;
    if (d !== 0) return Math.sign(d);
  }
  if (!x.pre || !y.pre) return x.pre ? -1 : y.pre ? 1 : 0;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Math.sign(Number(p) - Number(q));
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

/** Whether the automatic check should run now. A clock set back counts as due. */
export function dueForCheck(auto: boolean, lastCheck: number | null, now: number): boolean {
  if (!auto) return false;
  if (lastCheck == null) return true;
  return now - lastCheck >= CHECK_INTERVAL_MS || now < lastCheck;
}

/**
 * Whether a found version is shown: it must be newer than the running one; the automatic check
 * stays quiet about a skipped version, a check the user asked for ("Check for Updates…") shows it.
 */
export function shouldOffer(version: string, current: string, skipped: string | null, manual: boolean): boolean {
  if (compareVersions(version, current) <= 0) return false;
  return manual || skipped == null || compareVersions(version, skipped) !== 0;
}

/** Download progress in whole percent, or null while the size is unknown. */
export function percent(downloaded: number, total: number | null): number | null {
  if (total == null || total <= 0) return null;
  return Math.min(100, Math.floor((downloaded / total) * 100));
}
