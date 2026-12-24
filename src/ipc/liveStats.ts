/**
 * The stats dock of the Live Studio (`commands/live_stats.rs`; package P, `src/live/ui/StatsPanel.tsx`).
 * Part of the IPC layer; `api.ts` re-exports it. The Live Studio window only.
 */
import { invoke } from './invoke';

/** The computer's CPU load (`commands::live_stats::CpuLoad`). */
export interface LiveCpuLoad {
  /** Percent of all cores busy since the previous call (0–100); null on the first call or where the system does not tell. */
  percent: number | null;
  /** Logical cores. */
  cores: number;
}

export const liveStatsApi = {
  /** CPU load of the whole computer since the previous call (the web engine runs in its own processes). */
  cpu: () => invoke<LiveCpuLoad>('live_cpu'),
};
