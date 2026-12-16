/**
 * Background part of the complete backup (FEATURES F19), mounted once per window: hands the
 * settings to Rust and lets it start a due automatic backup (a minute after start, then every half
 * hour; Rust runs one job at a time), and reloads the window after a restore.
 */
import { useEffect } from 'react';
import { inTauri } from '../../ipc/api';
import { backupApi, listenBackupRestored } from '../../ipc/backup';

const FIRST_TICK_MS = 60_000;
const TICK_MS = 30 * 60_000;

export function useBackupAgent(): void {
  useEffect(() => {
    if (!inTauri()) return;
    // The backup logic loads with the first tick: every window parses the start bundle.
    const tick = () =>
      void import('./fullBackupModel')
        .then((m) => backupApi.autoTick(m.collectSettings(localStorage)))
        .catch(() => undefined);
    const first = setTimeout(tick, FIRST_TICK_MS);
    const every = setInterval(tick, TICK_MS);
    let off: (() => void) | null = null;
    let gone = false;
    void listenBackupRestored(() => location.reload())
      .then((u) => (gone ? u() : (off = u)))
      .catch(() => undefined);
    return () => {
      gone = true;
      clearTimeout(first);
      clearInterval(every);
      off?.();
    };
  }, []);
}
