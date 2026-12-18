import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  LOAD_TOLERANT_SCALE,
  PERF_SCALES,
  REPORT_ONLY,
  REPORT_ONLY_RUN_SCALE,
  RUST_FILTER,
  budgetTestFiles,
  buildReport,
  median,
  osKey,
  parseBudgetLines,
  parseScale,
  perfScale,
  reportsOnly,
  summaryMarkdown,
  tolerantScale,
  withScale,
} from './perf.mjs';

const ROOT = join(import.meta.dirname, '../..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

describe('perf gate helpers', () => {
  it('takes the median, the upper middle for an even count', () => {
    expect(median([9, 1, 5, 100, 3])).toBe(5);
    expect(median([4, 5, 6, 5000, 5])).toBe(5);
    expect(median([1, 2, 3, 4])).toBe(3);
    expect(median([7])).toBe(7);
    expect(() => median([])).toThrow();
  });

  it('has one scale factor per OS of the runners, none below 1', () => {
    expect(Object.keys(PERF_SCALES).sort()).toEqual(['linux', 'macos', 'macos-x64', 'windows']);
    for (const f of Object.values(PERF_SCALES)) expect(f).toBeGreaterThanOrEqual(1);
    // Where it gates, the gate must stay stricter than the normal runs, or it would catch nothing
    // they miss. The report-only runners keep a factor too: their report compares with it.
    const gating = Object.keys(PERF_SCALES).filter((k) => !REPORT_ONLY.includes(k));
    expect(gating.sort()).toEqual(['linux', 'macos', 'windows']);
    expect(Math.max(...gating.map((k) => PERF_SCALES[k]))).toBeLessThan(LOAD_TOLERANT_SCALE);
    for (const k of REPORT_ONLY) expect(PERF_SCALES[k]).toBeGreaterThanOrEqual(1);
    expect(() => perfScale('beos')).toThrow();
    expect([osKey('win32'), osKey('darwin'), osKey('linux')]).toEqual(['windows', 'macos', 'linux']);
  });

  it('gives the Intel Mac runners the Windows factor, the M-series ones the macOS one', () => {
    expect(perfScale('macos', 'x64')).toBe(PERF_SCALES.windows);
    expect(perfScale('macos', 'arm64')).toBe(PERF_SCALES.macos);
    expect([perfScale('linux', 'x64'), perfScale('linux', 'arm64')]).toEqual([PERF_SCALES.linux, PERF_SCALES.linux]);
    expect(perfScale('windows', 'x64')).toBe(PERF_SCALES.windows);
  });

  it('only reports on the Intel Mac runners; macOS on Apple silicon, Windows and Linux gate', () => {
    expect(REPORT_ONLY).toEqual(['macos-x64']);
    expect(reportsOnly('macos', 'x64')).toBe(true);
    expect([reportsOnly('macos', 'arm64'), reportsOnly('windows', 'x64'), reportsOnly('linux', 'x64'), reportsOnly('linux', 'arm64')]).toEqual([false, false, false, false]);
    // A report-only run measures with a scale no median reaches, so every case runs and prints.
    expect(REPORT_ONLY_RUN_SCALE).toBeGreaterThanOrEqual(100 * Math.max(...Object.values(PERF_SCALES)));
  });

  it('reports a case over its limit on a report-only runner without failing; a failed test still fails', () => {
    const now = new Date('2026-12-18T11:00:00Z');
    // Measured at the run scale (limit 50 × 1000), judged with the runner's factor 2.
    const measured = parseBudgetLines('BUDGET|chapter switch Psalm 119|184.9|190.0|50000.0|5|50.0\nBUDGET|cold open (all content files)|9.2|9.9|250000.0|5|250.0', 'rust');
    expect(measured.every((c) => c.ok)).toBe(true);
    const cases = withScale(measured, 2);
    expect(cases.map((c) => [c.limitMs, c.ok])).toEqual([[100, false], [500, true]]);
    const intel = buildReport({ cases, os: 'macos', arch: 'x64', label: 'macOS-x86_64', scale: 2, profile: 'release', reportOnly: true, now });
    expect(intel.ok).toBe(true);
    expect(intel.failures).toEqual([]);
    expect(intel.reportOnly).toBe(true);
    expect(intel.overBudget).toEqual(['rust: chapter switch Psalm 119: median 184.9 ms over 100 ms']);
    const md = summaryMarkdown(intel);
    expect(md).toContain('### Performance budgets macOS-x86_64 (macos, release, scale ×2): REPORTED, not gating (1 over budget)');
    expect(md).toContain('| chapter switch Psalm 119 | rust | 184.9 | 190.0 | 5 | 50 | 100 | 185 % | over (reported) |');
    expect(md).toContain('- reported: rust: chapter switch Psalm 119: median 184.9 ms over 100 ms');
    // A failed or incomplete run fails a report-only runner as well.
    const broken = buildReport({ cases, os: 'macos', arch: 'x64', scale: 2, profile: 'release', reportOnly: true, failures: ['rust: 3 budget cases ran, expected at least 25'], now });
    expect(broken.ok).toBe(false);
    expect(broken.failures).toEqual(['rust: 3 budget cases ran, expected at least 25']);
    // The same numbers on a gating runner fail.
    const arm = buildReport({ cases, os: 'macos', arch: 'arm64', scale: 2, profile: 'release', now });
    expect(arm.ok).toBe(false);
    expect(arm.failures).toEqual(['rust: chapter switch Psalm 119: median 184.9 ms over 100 ms']);
    expect(arm.reportOnly).toBeUndefined();
  });

  it('reads scales like the tests do and never lowers the tolerant one', () => {
    expect([parseScale(undefined), parseScale(' 2.5 '), parseScale('0.5'), parseScale('x'), parseScale('')]).toEqual([1, 2.5, 1, 1, 1]);
    expect(tolerantScale({})).toBe(String(LOAD_TOLERANT_SCALE));
    expect(tolerantScale({ SOZZINI_TIMING_SCALE: '9' })).toBe('9');
    expect(tolerantScale({ SOZZINI_TIMING_SCALE: '2' })).toBe(String(LOAD_TOLERANT_SCALE));
  });

  it('parses the BUDGET lines of cargo and vitest, old and new format', () => {
    const text = [
      'running 3 tests',
      'BUDGET|chapter switch KJV book 40|12.3|20.1|75.0|10|50.0',
      'test budget::tests::budget_chapter_switch ... ok',
      '\u001b[0mstdout BUDGET|search over 20 imported books (fixture)|80.0|95.5|300.0|5|300.0\r',
      'BUDGET|cold open (all content files)|40.0|44.0|250',
      'BUDGET|broken|x|1|2|3|4',
      'BUDGET||1|1|1|1|1',
    ].join('\n');
    const cases = parseBudgetLines(text, 'rust');
    expect(cases).toEqual([
      { name: 'chapter switch KJV book 40', source: 'rust', medianMs: 12.3, maxMs: 20.1, limitMs: 75, runs: 10, budgetMs: 50, ok: true },
      { name: 'search over 20 imported books (fixture)', source: 'rust', medianMs: 80, maxMs: 95.5, limitMs: 300, runs: 5, budgetMs: 300, ok: true },
      { name: 'cold open (all content files)', source: 'rust', medianMs: 40, maxMs: 44, limitMs: 250, runs: null, budgetMs: 250, ok: true },
    ]);
    expect(parseBudgetLines('BUDGET|slow|80.1|90|80.0|5|40.0', 'vitest')[0].ok).toBe(false);
  });

  it('builds a report that fails on a case over its limit or a failed run', () => {
    const now = new Date('2026-12-16T10:00:00Z');
    const ok = parseBudgetLines('BUDGET|a|10|12|50|5|25', 'rust');
    const good = buildReport({ cases: ok, os: 'windows', label: 'Windows-x64', scale: 2, profile: 'release', arch: 'x64', commit: 'abc', now });
    expect(good).toEqual({ schema: 1, ok: true, os: 'windows', arch: 'x64', label: 'Windows-x64', profile: 'release', scale: 2, commit: 'abc', generatedAt: '2026-12-16T10:00:00.000Z', failures: [], cases: ok });
    expect(JSON.parse(JSON.stringify(good))).toEqual(good);
    const over = buildReport({ cases: parseBudgetLines('BUDGET|b|60|70|50|5|25', 'vitest'), os: 'linux', scale: 2, profile: 'release', now });
    expect(over.ok).toBe(false);
    expect(over.label).toBe('linux');
    expect(over.failures).toEqual(['vitest: b: median 60 ms over 50 ms']);
    expect(buildReport({ cases: ok, os: 'linux', scale: 1.5, profile: 'release', failures: ['rust: 3 budget cases ran, expected at least 25'], now }).ok).toBe(false);
  });

  it('summarises the report as a Markdown table for the run page', () => {
    const r = buildReport({ cases: parseBudgetLines('BUDGET|a|10|12|50|5|25\nBUDGET|slow|60|70|50|5|25', 'rust'), os: 'macos', label: 'macOS-aarch64', scale: 1.5, profile: 'release', now: new Date(0) });
    const md = summaryMarkdown(r);
    expect(md).toContain('### Performance budgets macOS-aarch64 (macos, release, scale ×1.5): FAILED');
    expect(md).toContain('| slow | rust | 60.0 | 70.0 | 5 | 25 | 50 | 120 % | **OVER** |');
    expect(md).toContain('- rust: slow: median 60 ms over 50 ms');
  });

  it('finds the frontend budget tests by their use of withinBudget', () => {
    const dir = mkdtempSync(join(tmpdir(), 'f22-perf-'));
    try {
      mkdirSync(join(dir, 'core'), { recursive: true });
      mkdirSync(join(dir, 'testing'), { recursive: true });
      writeFileSync(join(dir, 'core', 'a.test.ts'), "it('stays fast: x', () => withinBudget('x', 5, f));");
      writeFileSync(join(dir, 'core', 'b.test.ts'), "it('other', () => {});");
      writeFileSync(join(dir, 'core', 'c.ts'), 'withinBudget(');
      writeFileSync(join(dir, 'testing', 'budget.test.ts'), 'withinBudget(');
      expect(budgetTestFiles(dir)).toEqual([join(dir, 'core', 'a.test.ts')]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const real = budgetTestFiles().map((f) => f.slice(ROOT.length + 1).replace(/\\/g, '/'));
    expect(real).toEqual(expect.arrayContaining(['src/core/bibleref/query.test.ts', 'src/panels/plans/builder/generate.test.ts']));
    // Every frontend budget sits in a test named "stays fast …", which the gate selects.
    for (const f of real) expect(read(f)).toMatch(/['"`]stays fast/);
  });
});

describe('perf gate wiring', () => {
  const yml = read('.github/workflows/release.yml');
  /** The lines of one job of the workflow (two-space indented key up to the next job). */
  const job = (name) => {
    const lines = yml.split('\n');
    const start = lines.indexOf(`  ${name}:`);
    expect(start, `job ${name}`).toBeGreaterThan(0);
    const end = lines.findIndex((l, i) => i > start && /^ {2}[a-z][a-z0-9-]*:\s*$/.test(l));
    return lines.slice(start, end < 0 ? undefined : end).join('\n');
  };
  /** One step of a job, from its `- name:` to the next step. */
  const step = (body, name) => {
    const at = body.indexOf(`      - name: ${name}\n`);
    expect(at, `step ${name}`).toBeGreaterThan(0);
    const next = body.indexOf('\n      - ', at + 1);
    return body.slice(at, next < 0 ? undefined : next);
  };

  it('runs the perf gate as its own step of job tests on Windows, Linux and macOS', () => {
    const tests = job('tests');
    for (const runner of ['windows-2025', 'ubuntu-24.04', 'ubuntu-24.04-arm', 'macos-15', 'macos-15-intel']) expect(tests).toContain(`runner: ${runner}`);
    const source = step(tests, 'Release tests, stage source');
    expect(source).toContain('run: node scripts/release-tests.mjs source --no-perf');
    const perf = step(tests, 'Performance budgets (perf gate)');
    expect(perf).toContain('id: perf');
    expect(perf).toContain("if: ${{ !cancelled() && steps.material.outcome == 'success' && steps.content.outcome == 'success' }}");
    expect(perf).toContain("SOZZINI_RELEASE_REQUIRE_CONTENT: '1'");
    expect(perf).toMatch(/run: node scripts\/release\/perf\.mjs --label "\$\{\{ matrix\.name \}\}" --out "\$RUNNER_TEMP\/perf\/perf-report-\$\{\{ matrix\.name \}\}\.json"/);
    // No scale in the workflow: the factors live in perf.mjs only, and so does the report-only
    // rule: the step itself never tolerates a failure, so a red gate stops the release everywhere.
    expect(tests).not.toContain('SOZZINI_TIMING_SCALE');
    expect(perf).not.toContain('continue-on-error');
    expect(perf).not.toContain('--gate');
    expect(tests).not.toMatch(/--scale\b/);
    const upload = step(tests, 'Upload the performance report');
    expect(upload).toContain("if: ${{ !cancelled() && steps.perf.outcome != 'skipped' }}");
    expect(upload).toMatch(/uses: actions\/upload-artifact@[0-9a-f]{40} /);
    expect(upload).toContain('name: perf-${{ matrix.name }}');
    expect(upload).toContain('path: ${{ runner.temp }}/perf/');
    // Order: after the normal tests, before the debug build of stage ui, while the content is there.
    const order = ['Release tests, stage source', 'Performance budgets (perf gate)', 'Upload the performance report', 'Release tests, stage ui (feature flows)', 'Remove secrets, content and test logs'].map((n) =>
      tests.indexOf(`- name: ${n}\n`),
    );
    expect(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1]))).toBe(true);
  });

  it('keeps the reports when the cleanup deletes the installers of the run', () => {
    expect(job('cleanup')).toContain(`select(.name | startswith("perf-") | not)`);
    // A red perf gate fails job tests, and the draft release needs tests.
    expect(job('release')).toMatch(/needs: \[[^\]]*\btests\b/);
  });

  it('keeps the budgets out of the normal Rust run and runs them through the gate locally', () => {
    const rt = read('scripts/release-tests.mjs');
    expect(rt).toContain("'--skip', RUST_FILTER");
    expect(rt).toContain('SOZZINI_TIMING_SCALE: tolerantScale()');
    expect(rt).toContain("'scripts/release/perf.mjs'");
    expect(rt).toContain("args.includes('--no-perf')");
    expect(RUST_FILTER).toBe('::budget_');
    // Every Rust budget test is named budget_*, so the filter finds it.
    const budget = read('src-tauri/src/budget.rs');
    expect(budget.match(/fn budget_[a-z0-9_]+\(\)/g)?.length).toBeGreaterThanOrEqual(9);
    expect(read('src-tauri/src/modules/tests_index.rs')).toContain('fn budget_search_over_20_imported_modules()');
  });
});
