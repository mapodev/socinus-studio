/**
 * Timing budgets of the frontend tests ("stays fast" cases), the counterpart of
 * `src-tauri/src/budget.rs`: a warm-up, then the median of several timed runs against a budget
 * times `SOZZINI_TIMING_SCALE`. The perf gate of the release build (`scripts/release/perf.mjs`,
 * docs/RELEASE.md "Performance budgets") runs the tests named "stays fast" alone with the scale of
 * the runner's OS and `SOZZINI_PERF_LINES=<file>`: each case appends one `BUDGET|…` line there for
 * the gate's report (vitest swallows console output of passing tests). The normal runs use the
 * load-tolerant scale. Only for tests.
 */
import { appendFileSync } from 'node:fs';

/** Same rule as `budget::parse_scale` in Rust: a finite number ≥ 1; anything else is 1. */
export function parseScale(raw: string | undefined): number {
  const f = raw == null || raw.trim() === '' ? NaN : Number(raw.trim());
  return Number.isFinite(f) && f >= 1 ? f : 1;
}

export function timingScale(): number {
  return parseScale(process.env.SOZZINI_TIMING_SCALE);
}

export interface Measured {
  median: number;
  max: number;
  runs: number;
}

/** Median (the upper middle for an even count, as in Rust) and maximum of `ms`. */
export function medianOf(ms: readonly number[]): Measured {
  if (ms.length === 0) throw new Error('no runs');
  const s = [...ms].sort((a, b) => a - b);
  return { median: s[Math.floor(s.length / 2)]!, max: s[s.length - 1]!, runs: s.length };
}

/** One untimed warm-up call of `fn`, then the median of `runs` timed calls (ms). */
export function measure(fn: () => unknown, runs = 5, now: () => number = () => performance.now()): Measured {
  fn();
  const times: number[] = [];
  for (let i = 0; i < Math.max(1, runs); i++) {
    const t0 = now();
    fn();
    times.push(now() - t0);
  }
  return medianOf(times);
}

export interface BudgetResult extends Measured {
  budget: number;
  /** budget × scale: what the median is held to. */
  limit: number;
  line: string;
}

/** The report line, the same format as `budget::budget_line` in Rust. */
export function budgetLine(name: string, m: Measured, budget: number, scale: number): string {
  return `BUDGET|${name.replace(/\|/g, '/')}|${m.median.toFixed(1)}|${m.max.toFixed(1)}|${(budget * scale).toFixed(1)}|${m.runs}|${budget.toFixed(1)}`;
}

/**
 * Measures `fn` and returns the median with its limit; appends the `BUDGET|` line to the file the
 * perf gate names (`SOZZINI_PERF_LINES`). The test asserts `median <= limit`.
 */
export function withinBudget(name: string, budget: number, fn: () => unknown, runs = 5): BudgetResult {
  const scale = timingScale();
  const m = measure(fn, runs);
  const line = budgetLine(name, m, budget, scale);
  const out = process.env.SOZZINI_PERF_LINES;
  if (out) appendFileSync(out, `${line}\n`);
  return { ...m, budget, limit: budget * scale, line };
}
