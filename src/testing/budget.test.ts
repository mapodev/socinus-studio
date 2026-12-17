import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { budgetLine, measure, medianOf, parseScale, timingScale, withinBudget } from './budget';

describe('timing budgets of the frontend tests', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('reads the scale like the Rust tests do', () => {
    expect(parseScale(undefined)).toBe(1);
    expect(parseScale(' 2.5 ')).toBe(2.5);
    expect(parseScale('4')).toBe(4);
    for (const bad of ['', '0.5', '-3', 'abc', 'NaN', 'Infinity']) expect(parseScale(bad)).toBe(1);
    vi.stubEnv('SOZZINI_TIMING_SCALE', '3');
    expect(timingScale()).toBe(3);
  });

  it('takes the median, so one slow run does not count', () => {
    expect(medianOf([9, 1, 5, 100, 3])).toEqual({ median: 5, max: 100, runs: 5 });
    expect(medianOf([4, 5, 6, 5000, 5]).median).toBe(5);
    expect(medianOf([1, 2, 3, 4]).median).toBe(3);
    expect(() => medianOf([])).toThrow();
  });

  it('warms up once and times every run', () => {
    let calls = 0;
    // now() is read at the start and the end of each timed run: 7, 2, 3, 900 and 2 ms.
    const stamps = [0, 7, 10, 12, 20, 23, 30, 930, 1000, 1002];
    const m = measure(() => calls++, 5, () => stamps.shift()!);
    expect(calls).toBe(6);
    expect(m).toEqual({ median: 3, max: 900, runs: 5 });
  });

  it('writes the report line of the Rust suite and scales the limit', () => {
    expect(budgetLine('parse | long', { median: 12, max: 30, runs: 5 }, 50, 1.5)).toBe('BUDGET|parse / long|12.0|30.0|75.0|5|50.0');
    vi.stubEnv('SOZZINI_TIMING_SCALE', '2');
    const dir = mkdtempSync(join(tmpdir(), 'f22-budget-'));
    try {
      const file = join(dir, 'lines.txt');
      vi.stubEnv('SOZZINI_PERF_LINES', file);
      const r = withinBudget('noop', 40, () => 1, 3);
      const s = withinBudget('second', 10, () => 1, 1);
      expect(r.limit).toBe(80);
      expect(r.runs).toBe(3);
      expect(r.line).toMatch(/^BUDGET\|noop\|[\d.]+\|[\d.]+\|80\.0\|3\|40\.0$/);
      expect(readFileSync(file, 'utf8')).toBe(`${r.line}\n${s.line}\n`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writes nothing outside the perf gate', () => {
    vi.stubEnv('SOZZINI_PERF_LINES', '');
    expect(withinBudget('quiet', 40, () => 1, 1).runs).toBe(1);
  });
});
