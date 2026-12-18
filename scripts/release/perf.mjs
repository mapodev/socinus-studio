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
 * cases must be there).
 *
 * The per-OS factors live here and nowhere else (PERF_SCALES). On an Intel Mac the factor follows
 * the runner's measured speed (SPEED_CALIBRATED): a first pass of the Rust cases with a high scale
 * measures it, the gate itself runs second. The normal test runs of a release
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
 * slower, Windows most of all (file system, Defender). Change a factor only with the report of a
 * few release runs in hand (docs/RELEASE.md "Performance budgets"). For `macos-x64` the factor is
 * only the floor: see SPEED_CALIBRATED.
 */
export const PERF_SCALES = Object.freeze({ linux: 1.5, macos: 1.5, 'macos-x64': 2, windows: 2 });
/**
 * Runners whose factor follows their measured speed. The Intel Mac runners (macos-15-intel) differ
 * by 2× from run to run, the others by at most a third: in the v0.5.0 release runs their speed
 * index (`speedIndex`) was 0.045, 0.050 and 0.091, chapter switch Psalm 119 89.7, 99.1 and
 * 184.9 ms, so no fixed factor both catches a regression and passes the slow runs (at ×2 the
 * second passed by 1 %, the third failed by 85 %).
 * Relative to its runner's speed, Psalm 119 cost the same on all 15 reports of those runs (29–41
 * times the index, Intel included): the slow runs were slow runners, not slow code. Here the factor
 * is that of the M-series Macs times the runner's speed over theirs; the other four runners keep
 * their fixed factors and still catch a change that makes every case slower.
 */
export const SPEED_CALIBRATED = Object.freeze(['macos-x64']);
/**
 * Speed index of the M-series runners (the machines the budgets are set for): 0.022, 0.023 and
 * 0.018 in the v0.5.0 release runs. The upper value, so the calibrated limits stay strict.
 */
export const REFERENCE_SPEED = 0.023;
/** Scale of the calibration pass: high enough that every case passes at its first attempt. */
export const CALIBRATION_SCALE = 1000;
/** Fewest Rust cases a speed index is taken from (the content cases; without them no calibration). */
export const MIN_CALIBRATION_CASES = 10;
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

/**
 * Speed of a runner: the median over its Rust cases of median ÷ budget (null with fewer than
 * MIN_CALIBRATION_CASES). The median of 30 cases moves little when a few of them get slower.
 */
export function speedIndex(cases) {
  const r = cases.filter((c) => c.source === 'rust' && c.budgetMs > 0).map((c) => c.medianMs / c.budgetMs);
  return r.length < MIN_CALIBRATION_CASES ? null : median(r);
}

/** Factor of a SPEED_CALIBRATED runner with speed index `speed`: never below its PERF_SCALES floor. */
export function calibratedScale(key, speed) {
  const f = (PERF_SCALES.macos * speed) / REFERENCE_SPEED;
  return Math.max(PERF_SCALES[key], Math.ceil(f * 100) / 100);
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

/** The JSON report of one run of the gate. */
export function buildReport({ cases, os, label = os, scale, speed = null, profile, failures = [], arch = process.arch, commit = process.env.GITHUB_SHA ?? null, now = new Date() }) {
  const over = cases.filter((c) => !c.ok).map((c) => `${c.source}: ${c.name}: median ${c.medianMs} ms over ${c.limitMs} ms`);
  const all = [...failures, ...over];
  // `speed`: the measured speed index the scale was calibrated from (SPEED_CALIBRATED runners only)
  return { schema: 1, ok: all.length === 0, os, arch, label, profile, scale, ...(speed === null ? {} : { speed }), commit, generatedAt: now.toISOString(), failures: all, cases };
}

const cell = (s) => String(s).replace(/\|/g, '/');

/** Markdown table of a report (GitHub step summary). */
export function summaryMarkdown(r) {
  const lines = [
    `### Performance budgets ${r.label} (${r.os}, ${r.profile}, scale ×${r.scale}): ${r.ok ? 'PASSED' : 'FAILED'}`,
    '',
    '| Case | Source | Median ms | Max ms | Runs | Budget ms | Limit ms | Use | Result |',
    '|---|---|---:|---:|---:|---:|---:|---:|---|',
    ...r.cases.map((c) => `| ${cell(c.name)} | ${c.source} | ${c.medianMs.toFixed(1)} | ${c.maxMs.toFixed(1)} | ${c.runs ?? ''} | ${c.budgetMs.toFixed(0)} | ${c.limitMs.toFixed(0)} | ${Math.round((100 * c.medianMs) / c.limitMs)} % | ${c.ok ? 'ok' : '**OVER**'} |`),
  ];
  if (r.failures.length) lines.push('', ...r.failures.map((f) => `- ${cell(f)}`));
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
  const fixed = opt(args, '--scale', null) !== null;
  let scale = fixed ? parseScale(opt(args, '--scale')) : perfScale(os);
  const label = opt(args, '--label', os);
  const release = !args.includes('--debug');
  const profile = release ? 'release' : 'debug';
  const out = resolve(opt(args, '--out', join(ROOT, 'dist-perf', 'perf-report.json')));
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const logs = join(ROOT, 'dist-release-tests', `perf-${stamp}`);
  mkdirSync(logs, { recursive: true });
  mkdirSync(dirname(out), { recursive: true });

  const contentDir = process.env.SOZZINI_CONTENT_DIR ?? join(ROOT, 'content');
  const requireContent = process.env.SOZZINI_RELEASE_REQUIRE_CONTENT === '1';
  const cargoArgs = ['test', '--lib', ...(release ? ['--release'] : []), RUST_FILTER, '--', '--test-threads=1', '--nocapture'];
  const rustDir = join(ROOT, 'src-tauri');
  let speed = null;
  if (!fixed && !args.includes('--skip-rust') && SPEED_CALIBRATED.includes(scaleKey(os))) {
    const env = { ...process.env, SOZZINI_TIMING_SCALE: String(CALIBRATION_SCALE), SOZZINI_CONTENT_DIR: contentDir };
    const r = run('cargo', cargoArgs, { cwd: rustDir, env, log: join(logs, 'rust-calibration.log') });
    speed = speedIndex(parseBudgetLines(r.stdout, 'rust'));
    if (speed !== null) scale = calibratedScale(scaleKey(os), speed);
    console.log(`perf: runner speed ${speed === null ? 'not measured (too few cases)' : `${speed.toFixed(4)}, M-series ${REFERENCE_SPEED}`}`);
  }
  const env = { ...process.env, SOZZINI_TIMING_SCALE: String(scale), SOZZINI_CONTENT_DIR: contentDir };
  const failures = [];
  const cases = [];
  console.log(`perf: ${label} (${os}), ${profile} profile, scale ×${scale}`);

  if (!args.includes('--skip-rust')) {
    const r = run('cargo', cargoArgs, { cwd: rustDir, env, log: join(logs, 'rust.log') });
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

  const report = buildReport({ cases, os, label, scale, speed, profile, failures });
  writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  const w = Math.max(4, ...cases.map((c) => c.name.length));
  console.log(`\n${'case'.padEnd(w)}  source  median ms  limit ms  runs`);
  for (const c of cases) {
    console.log(`${c.name.padEnd(w)}  ${c.source.padEnd(6)}  ${c.medianMs.toFixed(1).padStart(9)}  ${c.limitMs.toFixed(0).padStart(8)}  ${String(c.runs ?? '').padStart(4)}${c.ok ? '' : '  OVER'}`);
  }
  for (const f of report.failures) console.log(`perf: FAILED ${f}`);
  console.log(`perf: ${cases.filter((c) => c.ok).length} of ${cases.length} cases within budget; report ${out}; logs ${logs}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summaryMarkdown(report));
  return report.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exit(main(process.argv.slice(2)));
}
