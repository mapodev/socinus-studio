#!/usr/bin/env node
/**
 * Perf gate (docs/RELEASE.md "Performance budgets"): runs every timing budget alone, single
 * threaded, with the scale factor of this OS, and writes a machine-readable report.
 *
 *   node scripts/release/perf.mjs [--debug] [--out <json>] [--label <runner name>] [--scale <x>]
 *
 * 1. Rust: `cargo test --lib --release ::budget_ -- --test-threads=1 --nocapture` — every test whose
 *    name starts with `budget_` (`src-tauri/src/budget.rs` and the fixture case in
 *    `modules/tests_index.rs`). Each case runs a warm-up and N timed runs; the median counts, and a
 *    case over its limit is measured again after a pause (`budget::check`).
 * 2. Frontend: the vitest tests named "stays fast …" in the files that call `withinBudget`
 *    (`src/testing/budget.ts`), one file at a time.
 *
 * Both read the scale from `SOZZINI_TIMING_SCALE` (limit = budget × scale) and print one
 * `BUDGET|case|median|max|limit|runs|budget` line per case. The report (JSON, default
 * `dist-perf/perf-report.json`) lists every case with budget, limit, median, max, runs and OS; on
 * GitHub Actions a table goes into the step summary. Exit code 1 when a case is over its limit, a
 * test failed, or fewer cases ran than expected (`SOZZINI_RELEASE_REQUIRE_CONTENT=1`: the content
 * cases must be there). On the REPORT_ONLY runners (macOS Intel) cases over their limit are listed
 * as reported and do not fail; a failed test or missing cases still do.
 *
 * The per-OS factors live here and nowhere else (PERF_SCALES). The normal test runs of a release
 * skip these tests and use LOAD_TOLERANT_SCALE for the remaining timing assertions
 * (scripts/release-tests.mjs), so a busy runner fails no ordinary test while a real regression
 * still fails this gate. Logs: dist-release-tests/perf-<time>/ (the public CI log only shows case
 * names and numbers).
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * Scale factor of the budgets per OS of the GitHub runners (limit = budget × factor). The budgets
 * themselves are set for an M-series Mac with a margin of 2.5–10×; the shared 4-vCPU runners are
 * slower, Windows most of all (file system, Defender). The Intel Mac runners (macos-15-intel) are
 * much slower than the M-series ones: the first release run (v0.5.0) measured chapter switch
 * Psalm 119 at 89.7 ms there against 75 ms at ×1.5, while every other runner passed; so
 * `macos-x64` gets the Windows factor. Change a factor only with the report of a few release runs
 * in hand (docs/RELEASE.md "Performance budgets").
 */
export const PERF_SCALES = Object.freeze({ linux: 1.5, macos: 1.5, 'macos-x64': 2, windows: 2 });
/**
 * Runners whose budgets are measured and reported but do not gate the release (owner decision
 * 2026-12-18): the Intel Mac runners measured every case 4–6 times slower than the M-series ones
 * and vary twofold between runs (chapter switch Psalm 119: 89.7 ms, then 184.9 ms on the same
 * runner type with the chapter path unchanged), so their verdict says more about the runner than
 * about the app. Their report still applies their factor and lists every case over its limit;
 * a failed or missing test fails there as everywhere. Every other runner gates.
 */
export const REPORT_ONLY = Object.freeze(['macos-x64']);
/**
 * Scale the budget tests run with on a report-only runner: so high that no median fails its test
 * (every case runs and prints its line; Rust measures each case once, without the attempts after
 * a pause). The report then compares the medians with the runner's own factor (`withScale`).
 */
export const REPORT_ONLY_RUN_SCALE = 1000;
/** Scale of the timing assertions in the normal (parallel, load-tolerant) test runs. */
export const LOAD_TOLERANT_SCALE = 4;
/** cargo test filter: test names that start with `budget_` (and not e.g. `the_budget_is_…`). */
export const RUST_FILTER = '::budget_';
/** vitest name filter (a regular expression) of the frontend budget cases, "stays fast …". */
export const VITEST_NAME = 'stays.fast';
/** Rust cases with the content package (30 today; the open data check needs the open data file). */
export const MIN_RUST_CASES_WITH_CONTENT = 25;
/** Rust cases without content: the fixture case of `modules/tests_index.rs`. */
export const MIN_RUST_CASES_WITHOUT_CONTENT = 1;

/** OS key of PERF_SCALES for a Node `process.platform`. */
export function osKey(platform = process.platform) {
  if (platform === 'win32') return 'windows';
  if (platform === 'darwin') return 'macos';
  return 'linux';
}

/** Key of PERF_SCALES for an OS key and a Node `process.arch`: Intel Macs have their own factor. */
export function scaleKey(os, arch = process.arch) {
  return os === 'macos' && arch === 'x64' ? 'macos-x64' : os;
}

/** Does the perf gate only report (not fail on budgets) on this OS and architecture? */
export function reportsOnly(os, arch = process.arch) {
  return REPORT_ONLY.includes(scaleKey(os, arch));
}

export function perfScale(os, arch = process.arch) {
  const f = PERF_SCALES[scaleKey(os, arch)];
  if (f === undefined) throw new Error(`no perf scale for OS ${os}`);
  return f;
}

/** Same rule as `budget::parse_scale`: a finite number ≥ 1, else 1. */
export function parseScale(raw) {
  const f = raw == null || String(raw).trim() === '' ? NaN : Number(String(raw).trim());
  return Number.isFinite(f) && f >= 1 ? f : 1;
}

/** Scale for the normal test runs: the load-tolerant factor, or a larger one from the environment. */
export function tolerantScale(env = process.env) {
  return String(Math.max(LOAD_TOLERANT_SCALE, parseScale(env.SOZZINI_TIMING_SCALE)));
}

/** Median (the upper middle for an even count, as `budget::stats`) of numbers. */
export function median(xs) {
  if (!xs.length) throw new Error('median of nothing');
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/**
 * The `BUDGET|case|median|max|limit|runs|budget` lines of a test output, as cases. Older lines
 * without runs and budget (`BUDGET|case|median|max|limit`) count the limit as budget.
 */
export function parseBudgetLines(text, source) {
  const cases = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const at = raw.indexOf('BUDGET|');
    if (at < 0) continue;
    const [, name, med, max, limit, runs, budget] = raw.slice(at).trim().split('|');
    const n = (v) => (v === undefined || v === '' ? NaN : Number(v));
    const c = { name, source, medianMs: n(med), maxMs: n(max), limitMs: n(limit), runs: n(runs), budgetMs: n(budget) };
    if (!name || ![c.medianMs, c.maxMs, c.limitMs].every(Number.isFinite)) continue;
    if (!Number.isFinite(c.budgetMs)) c.budgetMs = c.limitMs;
    if (!Number.isFinite(c.runs)) c.runs = null;
    c.ok = c.medianMs <= c.limitMs;
    cases.push(c);
  }
  return cases;
}

/** The cases with the limits of `scale` (budget × scale), as measured at another scale. */
export function withScale(cases, scale) {
  return cases.map((c) => {
    const limitMs = c.budgetMs * scale;
    return { ...c, limitMs, ok: c.medianMs <= limitMs };
  });
}

/**
 * The JSON report of one run of the gate. `reportOnly` (REPORT_ONLY runners): cases over their
 * limit go to `overBudget` instead of `failures` and leave `ok` alone.
 */
export function buildReport({ cases, os, label = os, scale, profile, failures = [], reportOnly = false, arch = process.arch, commit = process.env.GITHUB_SHA ?? null, now = new Date() }) {
  const over = cases.filter((c) => !c.ok).map((c) => `${c.source}: ${c.name}: median ${c.medianMs} ms over ${c.limitMs} ms`);
  const all = reportOnly ? [...failures] : [...failures, ...over];
  const report = { schema: 1, ok: all.length === 0, os, arch, label, profile, scale, commit, generatedAt: now.toISOString(), failures: all, cases };
  return reportOnly ? { ...report, reportOnly: true, overBudget: over } : report;
}

const cell = (s) => String(s).replace(/\|/g, '/');

/** Markdown table of a report (GitHub step summary). */
export function summaryMarkdown(r) {
  const verdict = !r.ok ? 'FAILED' : r.reportOnly ? `REPORTED, not gating (${r.overBudget.length} over budget)` : 'PASSED';
  const lines = [
    `### Performance budgets ${r.label} (${r.os}, ${r.profile}, scale ×${r.scale}): ${verdict}`,
    '',
    '| Case | Source | Median ms | Max ms | Runs | Budget ms | Limit ms | Use | Result |',
    '|---|---|---:|---:|---:|---:|---:|---:|---|',
    ...r.cases.map((c) => `| ${cell(c.name)} | ${c.source} | ${c.medianMs.toFixed(1)} | ${c.maxMs.toFixed(1)} | ${c.runs ?? ''} | ${c.budgetMs.toFixed(0)} | ${c.limitMs.toFixed(0)} | ${Math.round((100 * c.medianMs) / c.limitMs)} % | ${c.ok ? 'ok' : r.reportOnly ? 'over (reported)' : '**OVER**'} |`),
  ];
  if (r.failures.length) lines.push('', ...r.failures.map((f) => `- ${cell(f)}`));
  if (r.reportOnly) lines.push('', `Report only on this runner (REPORT_ONLY in scripts/release/perf.mjs): cases over their limit do not fail the gate.`, ...r.overBudget.map((f) => `- reported: ${cell(f)}`));
  return `\n${lines.join('\n')}\n`;
}

/** Test files under `dir` that measure a frontend budget (call `withinBudget`), sorted. */
export function budgetTestFiles(dir = join(ROOT, 'src')) {
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) {
        if (e.name !== 'node_modules') walk(p);
      } else if (/\.test\.tsx?$/.test(e.name) && relative(dir, p).split(sep)[0] !== 'testing' && /\bwithinBudget\(/.test(readFileSync(p, 'utf8'))) {
        out.push(p);
      }
    }
  };
  walk(dir);
  return out.sort();
}

// ---------------------------------------------------------------------------------------------

function opt(args, name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
}

function run(cmd, cmdArgs, { cwd = ROOT, env, log }) {
  const win = process.platform === 'win32';
  const r = spawnSync(cmd, cmdArgs, { cwd, env, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, shell: win && cmd === 'npx' });
  const text = `${r.stdout ?? ''}\n${r.stderr ?? ''}${r.error ? `\n${r.error.message}\n` : ''}`;
  writeFileSync(log, text);
  return { status: r.status ?? 1, stdout: r.stdout ?? '', text };
}

/** Lines of a failed run that are safe for a public log: test names and our own messages. */
function failureLines(text) {
  return text
    .split(/\r?\n/)
    .filter((l) => /^test .* FAILED$|over budget|^ FAIL |Test Files .*failed|^error(\[E\d+\])?:/.test(l))
    .map((l) => l.slice(0, 200))
    .slice(0, 40);
}

function main(args) {
  const os = osKey();
  const scale = opt(args, '--scale', null) !== null ? parseScale(opt(args, '--scale')) : perfScale(os);
  const label = opt(args, '--label', os);
  // `--gate` makes a report-only runner gate (to try the budgets there by hand).
  const reportOnly = !args.includes('--gate') && reportsOnly(os);
  const release = !args.includes('--debug');
  const profile = release ? 'release' : 'debug';
  const out = resolve(opt(args, '--out', join(ROOT, 'dist-perf', 'perf-report.json')));
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const logs = join(ROOT, 'dist-release-tests', `perf-${stamp}`);
  mkdirSync(logs, { recursive: true });
  mkdirSync(dirname(out), { recursive: true });

  const contentDir = process.env.SOZZINI_CONTENT_DIR ?? join(ROOT, 'content');
  const requireContent = process.env.SOZZINI_RELEASE_REQUIRE_CONTENT === '1';
  const env = { ...process.env, SOZZINI_TIMING_SCALE: String(reportOnly ? REPORT_ONLY_RUN_SCALE : scale), SOZZINI_CONTENT_DIR: contentDir };
  const failures = [];
  const cases = [];
  console.log(`perf: ${label} (${os}), ${profile} profile, scale ×${scale}`);
  if (reportOnly) console.log('perf: report only on this runner (REPORT_ONLY): every case is measured and listed with its limit; cases over it do not fail the gate, failed tests do');

  if (!args.includes('--skip-rust')) {
    const r = run('cargo', ['test', '--lib', ...(release ? ['--release'] : []), RUST_FILTER, '--', '--test-threads=1', '--nocapture'], {
      cwd: join(ROOT, 'src-tauri'),
      env,
      log: join(logs, 'rust.log'),
    });
    const found = parseBudgetLines(r.stdout, 'rust');
    cases.push(...found);
    const min = requireContent ? MIN_RUST_CASES_WITH_CONTENT : MIN_RUST_CASES_WITHOUT_CONTENT;
    if (r.status !== 0) failures.push(`rust: cargo test ${RUST_FILTER} failed (exit ${r.status})`);
    if (found.length < min) failures.push(`rust: ${found.length} budget cases ran, expected at least ${min}`);
    if (r.status !== 0) for (const l of failureLines(r.text)) console.log(`    ${l}`);
  }

  if (!args.includes('--skip-vitest')) {
    const files = budgetTestFiles().map((f) => relative(ROOT, f).replace(/\\/g, '/'));
    const lines = join(logs, 'vitest-budget-lines.txt');
    rmSync(lines, { force: true });
    const r = run('npx', ['vitest', 'run', ...files, '-t', VITEST_NAME, '--no-file-parallelism'], { env: { ...env, SOZZINI_PERF_LINES: lines }, log: join(logs, 'vitest.log') });
    const found = parseBudgetLines(existsSync(lines) ? readFileSync(lines, 'utf8') : '', 'vitest');
    cases.push(...found);
    if (r.status !== 0) failures.push(`vitest: budget tests (${VITEST_NAME}) failed (exit ${r.status})`);
    if (found.length < files.length) failures.push(`vitest: ${found.length} budget cases from ${files.length} files`);
    if (r.status !== 0) for (const l of failureLines(r.text)) console.log(`    ${l}`);
  }

  const report = buildReport({ cases: reportOnly ? withScale(cases, scale) : cases, os, label, scale, profile, failures, reportOnly });
  writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  const w = Math.max(4, ...cases.map((c) => c.name.length));
  console.log(`\n${'case'.padEnd(w)}  source  median ms  limit ms  runs`);
  for (const c of report.cases) {
    console.log(`${c.name.padEnd(w)}  ${c.source.padEnd(6)}  ${c.medianMs.toFixed(1).padStart(9)}  ${c.limitMs.toFixed(0).padStart(8)}  ${String(c.runs ?? '').padStart(4)}${c.ok ? '' : reportOnly ? '  OVER (reported)' : '  OVER'}`);
  }
  for (const f of report.failures) console.log(`perf: FAILED ${f}`);
  for (const f of report.overBudget ?? []) console.log(`perf: REPORTED, not gating: ${f}`);
  const only = reportOnly ? ` (report only: ${report.overBudget.length} over budget, not gating)` : '';
  console.log(`perf: ${report.cases.filter((c) => c.ok).length} of ${report.cases.length} cases within budget${only}; report ${out}; logs ${logs}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summaryMarkdown(report));
  return report.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exit(main(process.argv.slice(2)));
}
