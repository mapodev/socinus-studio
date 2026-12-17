/**
 * Pure helpers of Settings › Sync: passphrase rule, status line, preview totals, provider of a
 * detected cloud folder, conflict marks, the QR code of "Connect a phone".
 */
import type { SyncConflict, SyncPreview, SyncSibling, SyncStatus } from '../../ipc/api';

export const PROVIDERS = ['dropbox', 'onedrive', 'icloud', 'gdrive', 'nextcloud', 'syncthing'] as const;
export type Provider = (typeof PROVIDERS)[number];

/** The provider of a cloud folder found on this computer (`sync_targets` names). */
export function providerOf(name: string): Provider | null {
  const n = name.toLowerCase().replace(/\s+/g, '');
  if (n.startsWith('dropbox')) return 'dropbox';
  if (n.startsWith('onedrive')) return 'onedrive';
  if (n.startsWith('icloud')) return 'icloud';
  if (n.startsWith('googledrive')) return 'gdrive';
  if (n.startsWith('nextcloud')) return 'nextcloud';
  if (n.startsWith('syncthing') || n === 'sync') return 'syncthing';
  return null;
}

export type PassphraseProblem = 'short' | 'repeat' | 'mismatch' | 'long';

/** Spec §10.1: at least 10 characters (after NFC), not one repeated character; typed twice. */
export function passphraseProblem(p: string, again: string): PassphraseProblem | null {
  const chars = [...p.normalize('NFC')];
  if (chars.length < 10) return 'short';
  if (chars.length > 256) return 'long';
  if (chars.every((c) => c === chars[0])) return 'repeat';
  if (p !== again) return 'mismatch';
  return null;
}

/** Totals of a join preview: entries added here, sent to the file, and matched. */
export function previewTotals(p: SyncPreview | null): { toHere: number; toFile: number; matched: number } {
  const sum = (m: Record<string, number> | undefined) => Object.values(m ?? {}).reduce((a, b) => a + b, 0);
  return { toHere: sum(p?.toHere), toFile: sum(p?.toFile), matched: sum(p?.matched) };
}

/** States that need the user (shown as a warning, not a progress line). */
export function needsAttention(s: SyncStatus): boolean {
  return (
    ['missing', 'key', 'newer', 'foreign', 'otherSet', 'security', 'tooLarge', 'removed', 'error'].includes(s.state) ||
    // a pause after failures needs the user; a pause the user chose does not
    (s.state === 'paused' && !s.userPaused) ||
    s.held > 0 ||
    (s.heldDeletes ?? 0) > 0 ||
    (s.siblingsRefused ?? 0) > 0 ||
    s.repairOffered ||
    s.rejoin
  );
}

/** Why a conflicted copy is not merged yet: the text key below `sync.copy.`. */
export function copyReason(c: SyncSibling): string {
  if (c.state === 'retiring') return c.code === 'E_NAME_TOO_LONG' ? 'nameTooLong' : 'retiring';
  switch (c.code) {
    case null:
      return 'queued';
    case 'E_PLACEHOLDER':
      return 'online';
    case 'E_IO':
    case 'E_TIMEOUT':
      return 'locked';
    case 'E_OTHER_SET':
      return 'otherSet';
    case 'E_DOWNGRADE':
      return 'encryption';
    case 'E_MAJOR':
      return 'newer';
    case 'E_TOO_LARGE':
      return 'tooLarge';
    case 'E_NEED_KEY':
    case 'E_WRONG_KEY':
      return 'key';
    default:
      // invalid bytes: still arriving while they change, damaged once they stay the same
      return c.state === 'refused' ? 'damaged' : 'incomplete';
  }
}

/** Keys `entity:id` of the conflict copies, for markers in lists. */
export function conflictKeys(list: readonly SyncConflict[]): Set<string> {
  return new Set(list.map((c) => `${c.entity}:${c.id}`));
}

/** A default device name from the platform (the user can change it). */
export function defaultDeviceName(platform: string): string {
  const p = platform.toLowerCase();
  if (p.includes('mac')) return 'Mac';
  if (p.includes('win')) return 'Windows PC';
  if (p.includes('linux')) return 'Linux PC';
  return 'Computer';
}

/** The file name shown for a path (the folder is shown separately). */
export function fileName(path: string | null): string {
  if (!path) return '';
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] ?? path;
}

/** The folder of a path. */
export function folderOf(path: string | null): string {
  if (!path) return '';
  const i = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return i > 0 ? path.slice(0, i) : path;
}

/** The text key (and code) for an error of a sync command. */
export function errorKey(error: unknown): { key: string; code: string } {
  const code = String(error instanceof Error ? error.message : error);
  if (/^sync\.err\.\w+$/.test(code)) return { key: code, code };
  if (code === 'E_WRONG_KEY') return { key: 'sync.err.wrongKey', code };
  if (code === 'E_NEED_KEY') return { key: 'sync.err.needKey', code };
  if (code === 'E_DOWNGRADE') return { key: 'sync.err.downgrade', code };
  return { key: 'sync.err.generic', code: code.slice(0, 80) };
}

/** Quiet zone around a QR code in modules (ISO/IEC 18004 asks for 4). */
export const QR_QUIET = 4;

/**
 * SVG path of the dark modules of a QR code (`modules`: `width * width` characters, `1` = dark),
 * one rectangle per run of dark modules in a row, shifted by the quiet zone. Empty for a matrix
 * of the wrong size, so a broken answer never draws a code that scans to something else.
 */
export function qrPath(width: number, modules: string): string {
  if (!Number.isInteger(width) || width < 21 || width > 177 || modules.length !== width * width || /[^01]/.test(modules)) return '';
  const out: string[] = [];
  for (let y = 0; y < width; y++) {
    let x = 0;
    while (x < width) {
      if (modules[y * width + x] !== '1') {
        x++;
        continue;
      }
      const start = x;
      while (x < width && modules[y * width + x] === '1') x++;
      out.push(`M${start + QR_QUIET} ${y + QR_QUIET}h${x - start}v1h${start - x}z`);
    }
  }
  return out.join('');
}
