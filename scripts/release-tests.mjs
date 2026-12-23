#!/usr/bin/env node
/**
 * Release tests (docs/RELEASE.md, "Release tests"): one command, one summary, exit code 1 when
 * anything failed. `scripts/release.mjs` runs `source` in its preflight and the build scripts run
 * `bundle` on every bundle they built, so a release stops at the first red stage.
 *
 *   npm run test:release [source]              repository checks, TypeScript, vitest, tab drag and
 *                                              drop in headless WebKit/Chromium (e2e:dnd), Rust (all
 *                                              tests with the content package, the perf gate,
 *                                              the import matrix as golden test)
 *   npm run test:release bundle <path>         a built bundle: .app/.dmg (smoke-macos.sh, on macOS),
 *                                              .deb [+ .AppImage] (smoke-linux.sh, Docker), Windows
 *                                              setup .exe (smoke-windows.sh on Windows, else
 *                                              smoke-windows-wine.sh, Docker + Wine), Microsoft
 *                                              Store .msix (smoke-msix.ps1, on Windows)
 *   npm run test:release ui [<debug binary>] [--only <area>,…]
 *                                              feature flows in the running app through the QA hook of
 *                                              debug builds (scripts/release/ui-flows.mjs, flows in
 *                                              scripts/release/flows/); without a binary it builds one
 *                                              (tauri build --debug --no-bundle, SOZZINI_QA_BUILD=1:
 *                                              with the flows' test bridge); Linux without a
 *                                              display runs them under xvfb-run
 *   npm run test:release updater [args]        latest.json, signatures and checksums of a release
 *                                              (scripts/release/verify-updater.mjs, same arguments)
 *
 * Options of `source`: `--debug` tests the debug profile (faster when no release build is cached);
 * default is the release profile the bundles are built with. `--no-perf` leaves out the perf gate
 * (scripts/release/perf.mjs; the GitHub workflow runs it as its own step).
 * Environment: SOZZINI_CONTENT_DIR (default: ./content), SOZZINI_TESTFILES (private test documents
 * of the import matrix, default ../sozzini-studio-targets/testdateien next to the checkout's parent),
 * SOZZINI_RELEASE_NO_PRIVATE_DOCS=1 (no private documents on this machine: the matrix step is
 * reported as skipped instead of failing), SOZZINI_RELEASE_NO_E2E=1 (no Playwright browsers: the
 * drag-and-drop step is reported as skipped), SOZZINI_APP_LOCK (lock folder held while a bundle's
 * GUI runs; default ~/Projekte/sozzini-studio-targets/app.lock when that folder's parent exists).
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RUST_FILTER, tolerantScale } from './release/perf.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const stage = args[0] && !args[0].startsWith('--') ? args.shift() : 'source';
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
// Outside dist-release/: everything in there is uploaded to the GitHub release.
const OUT = join(ROOT, 'dist-release-tests');
const LOGS = join(OUT, `${stage}-${stamp}`);
/** A bundle that passed stage `bundle` leaves `passed/<sha256>`; `release.mjs upload` requires it. */
export const PASSED = join(OUT, 'passed');
const results = [];

function fmt(ms) {
  const s = Math.round(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s` : `${s}s`;
}

/**
 * Variables that would change what is tested: SOZZINI_SHOTS turns off the file approval of debug
 * builds; for a bundle, SOZZINI_CONTENT_DIR / SOZZINI_DATA_DIR would make the app use the
 * checkout's content or another data folder instead of its own.
 */
const SCRUB = ['SOZZINI_SHOTS'];
const SCRUB_BUNDLE = [...SCRUB, 'SOZZINI_CONTENT_DIR', 'SOZZINI_DATA_DIR', 'SOZZINI_QA_DIR'];

/**
 * Runs one step with its output in a log file; returns true when it passed. `count` turns the
 * output into the detail of the summary; `min` fails a cargo/vitest step that ran fewer tests
 * (a name filter that no longer matches would otherwise pass with 0 tests).
 */
function step(name, cmd, cmdArgs, { cwd = ROOT, env = {}, count, min, scrub = SCRUB } = {}) {
  mkdirSync(LOGS, { recursive: true });
  const log = join(LOGS, `${results.length + 1}-${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.log`);
  const out = createWriteStream(log);
  const t0 = Date.now();
  process.stdout.write(`release-tests: ${name} … `);
  return new Promise((done) => {
    const base = { ...process.env };
    for (const k of scrub) delete base[k];
    // Windows: npx is a .cmd script (needs a shell; its arguments here have no spaces) and Python
    // is `python`.
    const win = process.platform === 'win32';
    const exe = win && cmd === 'python3' ? 'python' : cmd;
    const child = spawn(exe, cmdArgs, { cwd, env: { ...base, ...env }, stdio: ['ignore', 'pipe', 'pipe'], shell: win && cmd === 'npx' });
    let text = '';
    const take = (b) => {
      out.write(b);
      text += b.toString();
      if (text.length > 4_000_000) text = text.slice(-2_000_000);
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('error', (e) => take(Buffer.from(`\n${e.message}\n`)));
    child.on('close', (code) => {
      out.end();
      const ms = Date.now() - t0;
      const detail = count ? count(text) : '';
      const ran = Number(/(\d+) passed/.exec(detail)?.[1] ?? 0);
      const ok = code === 0 && (min === undefined || ran >= min);
      if (code === 0 && !ok) text += `\nrelease-tests: only ${ran} tests ran, expected at least ${min}\n`;
      // A failed step keeps the end of its output: stepWithRetry reads the failed tests from it.
      results.push({ name, ok, ms, detail, log, ...(ok ? {} : { text: text.slice(-200_000) }) });
      console.log(`${ok ? 'ok' : 'FAILED'} (${fmt(ms)}${detail ? `, ${detail}` : ''})`);
      if (!ok) {
        const lines = process.env.GITHUB_ACTIONS === 'true' ? publicLines(text) : text.trimEnd().split('\n');
        const tail = failureTail(lines).join('\n');
        console.log(`${tail.replace(/^/gm, '    ')}\n    full log: ${log}`);
      }
      done(ok);
    });
  });
}

/** At most this many failed tests (or flows) are taken for runner noise and run once more. */
const RETRY_MAX_FAILED = 3;

/**
 * `step`, and when it fails with at most RETRY_MAX_FAILED failed tests, once more: GitHub's shared
 * runners (above all the Intel Macs) now and then miss a timing or a wait that passes on every
 * other run (runs 50404840101, 50416190476). `failedOf(text)` gives the failed tests of the first
 * run – an empty list means "not a few failed tests" (a crash, a build error, a count below `min`)
 * and is never retried; `retryArgs(failed)` the arguments of the second run (default: the same).
 * Both runs stay in the log and the summary; the step passes only when the second run passes, and
 * is then listed as `ok*` with the tests that failed the first time. SOZZINI_RELEASE_NO_RETRY=1
 * turns this off.
 */
async function stepWithRetry(name, cmd, cmdArgs, opts, { failedOf, retryArgs = () => cmdArgs, retryOpts = () => opts } = {}) {
  if (await step(name, cmd, cmdArgs, opts)) return true;
  const first = results.at(-1);
  const failed = process.env.SOZZINI_RELEASE_NO_RETRY === '1' ? [] : failedOf(first.text ?? '');
  if (failed.length === 0 || failed.length > RETRY_MAX_FAILED) return false;
  console.log(`release-tests: ${name}: ${failed.length} failed (${failed.join(', ')}); running it once more`);
  const ok = await step(`${name} (second run)`, cmd, retryArgs(failed), retryOpts(failed));
  const second = results.pop();
  results.pop();
  results.push(
    ok
      ? { name, ok: true, flaky: true, ms: first.ms + second.ms, detail: `${second.detail}; second run, first failed: ${failed.join(', ')}`, log: second.log }
      : { name, ok: false, ms: first.ms + second.ms, detail: `${first.detail}; second run failed too: ${second.detail}`, log: second.log },
  );
  return ok;
}

/** Failed Rust tests of `cargo test` (`test <path> ... FAILED`). */
export function cargoFailed(text) {
  return [...text.matchAll(/^test (\S+) \.\.\. FAILED$/gm)].map((m) => m[1]);
}
/** Failed flows of ui-flows.mjs (`ui-flows: FAIL <area> › <flow>`). */
export function uiFailed(text) {
  return [...text.matchAll(/^ui-flows: FAIL (.+)$/gm)].map((m) => m[1].trim());
}
/** Failed files of vitest (` FAIL  <file> > …`), or the error kinds of a run whose tests all passed. */
export function vitestFailed(text) {
  const plain = text.replace(/\x1b\[[0-9;]*m/g, '');
  const files = [...new Set([...plain.matchAll(/^\s*FAIL\s+(\S+)/gm)].map((m) => m[1]))];
  if (files.length) return files;
  // All tests passed, yet vitest failed: an error outside the tests (EnvironmentTeardownError).
  return /Tests\s+(?!.*failed)[^\n]*passed/.test(plain) ? [...new Set([...plain.matchAll(/^\s*(\w*Error)\b/gm)].map((m) => m[1]))].slice(0, 1) : [];
}
/** Failed cases of e2e:dnd (`FAIL  <browser>/<case>`). */
export function e2eFailed(text) {
  return [...text.matchAll(/FAIL\s+(\S+\/[^\n]+)/g)].map((m) => m[1].trim());
}

/**
 * The lines of a failed step that may go into the public GitHub Actions log: those of our own
 * scripts (check names, stages, errors) and the names of failed tests with where they failed –
 * never app output or an assertion message, which may quote a protected work. Python tracebacks
 * and errors keep only their type; cargo panics, tsc errors, vitest and e2e failures only their
 * test name, file position or error code.
 */
export function publicLines(text) {
  const out = [];
  // vitest colours its report on CI: the codes would hide the line starts.
  for (const raw of text.replace(/\x1b\[[0-9;]*m/g, '').trimEnd().split('\n')) {
    const l = raw.replace(/\r$/, '');
    let m;
    if (/^(smoke[-a-z]*:|old-data[a-z_]*:|check-[a-z]+:|release-tests:|ui-flows:|e2e:dnd:|STARTUP\||==>|ci:|Traceback|  File ")/.test(l)) out.push(l);
    // vitest teardown: which module still loaded after its test file ended – repo paths only.
    else if ((m = /^EnvironmentTeardownError: (?:\[vitest-worker\]: Closing rpc while "\w+" was pending|Cannot load '[\w@./\\:~-]+'(?: imported from [\w@./\\:~-]+)?)/.exec(l))) out.push(m[0]);
    else if (/^[A-Za-z_.]*(Error|Exception)\b/.test(l)) out.push(l.replace(/:.*$/, ': (message withheld in CI logs)'));
    // vitest unhandled errors: `This error originated in "src/x.test.tsx" test file.`
    else if ((m = /^This error originated in "[\w./\\-]+" test file/.exec(l))) out.push(m[0]);
    // cargo test: `test a::b ... FAILED`, `thread 'a::b' (123) panicked at src/x.rs:1:2:`
    else if ((m = /^test [\w:]+ \.\.\. FAILED$/.exec(l))) out.push(m[0]);
    else if ((m = /^thread '[\w:]+'(?: \(\d+\))? panicked at [\w./\\-]+:\d+:\d+/.exec(l))) out.push(m[0]);
    // tsc: `src/x.ts(1,2): error TS2305`
    else if ((m = /^[\w./\\-]+\(\d+,\d+\): error TS\d+/.exec(l))) out.push(m[0]);
    // vitest: ` FAIL  src/x.test.ts > suite > test`; e2e:dnd: `FAIL  webkit/html5: case`
    else if (/^ ?FAIL {2}\S/.test(l)) out.push(l.trim());
  }
  return out.map((l) => l.slice(0, 200));
}

/**
 * What the log shows of a failed step: the last `tail` lines, and before them every earlier line
 * naming a failure (up to 60) with the `why:` facts a failed flow check printed under it
 * (`ui-flows:     why: …`, scripts/release/ui-flows.mjs), so a failure from early in a long
 * run still explains itself.
 */
export function failureTail(lines, tail = 40) {
  const failing = lines.slice(0, -tail).filter((l) => /FAIL|panicked|^ui-flows: +why: /.test(l)).slice(0, 60);
  return [...failing, ...lines.slice(-tail)];
}

function skipped(name, why) {
  results.push({ name, ok: true, skipped: true, ms: 0, detail: why });
  console.log(`release-tests: ${name} … skipped (${why})`);
}

/** "N passed" of cargo test (all binaries) or vitest. */
function cargoCount(text) {
  let passed = 0;
  let failed = 0;
  for (const m of text.matchAll(/test result: \w+\. (\d+) passed; (\d+) failed/g)) {
    passed += Number(m[1]);
    failed += Number(m[2]);
  }
  return `${passed} passed${failed ? `, ${failed} failed` : ''}`;
}
/** "N passed" of scripts/e2e/dnd.mjs. */
function e2eCount(text) {
  const m = /e2e:dnd: (\d+) passed, (\d+) failed, (\d+) skipped/.exec(text);
  return m ? `${m[1]} passed${m[2] !== '0' ? `, ${m[2]} failed` : ''}` : '';
}
/** "N passed" of scripts/release/perf.mjs (cases within budget). */
function perfCount(text) {
  const m = /perf: (\d+) of (\d+) cases within budget/.exec(text);
  return m ? `${m[1]} passed${m[1] !== m[2] ? `, ${Number(m[2]) - Number(m[1])} over` : ''}` : '';
}
function vitestCount(text) {
  const plain = text.replace(/\x1b\[[0-9;]*m/g, '');
  const m = plain.match(/Tests\s+(.*?)\s*\(\d+\)/);
  return m ? m[1].trim() : '';
}

function summary() {
  const total = results.reduce((a, r) => a + r.ms, 0);
  const failed = results.filter((r) => !r.ok);
  console.log(`\nrelease-tests ${stage}: ${failed.length ? 'FAILED' : 'PASSED'} in ${fmt(total)}`);
  for (const r of results) console.log(`  ${r.skipped ? 'SKIP' : r.flaky ? 'ok* ' : r.ok ? 'ok  ' : 'FAIL'}  ${r.name.padEnd(46)} ${r.skipped ? '' : fmt(r.ms).padStart(6)}  ${r.detail}`);
  console.log(`  logs: ${LOGS}`);
  // GitHub Actions: the step names and counts on the run page (no output of the app or the tests).
  if (process.env.GITHUB_STEP_SUMMARY) {
    const rows = results.map((r) => `| ${r.name} | ${r.skipped ? 'SKIP' : r.flaky ? 'ok (second run)' : r.ok ? 'ok' : '**FAIL**'} | ${r.skipped ? '' : fmt(r.ms)} | ${String(r.detail).replace(/\|/g, '/')} |`);
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n### Release tests, stage ${stage} (${process.platform}): ${failed.length ? 'FAILED' : 'PASSED'}\n\n| Step | Result | Time | Detail |\n|---|---|---:|---|\n${rows.join('\n')}\n`);
  }
  process.exit(failed.length ? 1 : 0);
}

// ---------------------------------------------------------------------------------------------

function contentDir() {
  const dir = process.env.SOZZINI_CONTENT_DIR ?? join(ROOT, 'content');
  if (!existsSync(join(dir, 'bible.szdb'))) {
    console.error(`release-tests: no content package in ${dir} (npm run pack, or set SOZZINI_CONTENT_DIR)`);
    process.exit(1);
  }
  return dir;
}

/**
 * Folders of the private import-matrix documents, or null: `night-1011/formats` and every other
 * folder directly under SOZZINI_TESTFILES (testers' documents). The golden test fails when a
 * document of the golden file is missing, so an incomplete set cannot pass.
 */
function matrixDirs() {
  const base = process.env.SOZZINI_TESTFILES ?? join(homedir(), 'Projekte', 'sozzini-studio-targets', 'testdateien');
  const formats = join(base, 'night-1011', 'formats');
  if (!existsSync(formats)) return null;
  const others = readdirSync(base, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name !== 'night-1011')
    .map((e) => join(base, e.name));
  return [formats, ...others];
}

async function source() {
  const release = !args.includes('--debug');
  const content = contentDir();
  if (!existsSync(join(ROOT, 'src-tauri/src/keys/material.generated.rs'))) {
    console.error('release-tests: key material missing (src-tauri/src/keys/material.generated.rs)');
    process.exit(1);
  }
  // Content tests skip themselves when no package is found; here a missing package is an error.
  const rustEnv = { SOZZINI_CONTENT_DIR: content, SOZZINI_RELEASE_REQUIRE_CONTENT: '1' };
  const profile = release ? ['--release'] : [];
  const cwd = join(ROOT, 'src-tauri');
  await step('repository check (check-repo --all)', 'node', ['scripts/check-repo.mjs', '--all']);
  // THIRD-PARTY-NOTICES.md matches Cargo.lock / package-lock.json (reads cargo metadata and node_modules, builds nothing).
  await step('third-party notices up to date', 'node', ['scripts/licenses/notices.mjs', '--check']);
  await step('TypeScript (tsc --noEmit)', 'npx', ['tsc', '-p', 'tsconfig.json', '--noEmit']);
  await stepWithRetry('vitest (frontend + release scripts)', 'npx', ['vitest', 'run'], { env: { SOZZINI_TIMING_SCALE: tolerantScale() }, count: vitestCount, min: 2000 }, { failedOf: vitestFailed });
  // Tab drag and drop in the real frontend, headless WebKit + Chromium (scripts/e2e/dnd.mjs).
  if (process.env.SOZZINI_RELEASE_NO_E2E === '1') skipped('tab drag and drop (e2e:dnd)', 'SOZZINI_RELEASE_NO_E2E=1');
  else await stepWithRetry('tab drag and drop (e2e:dnd, WebKit + Chromium)', 'node', ['scripts/e2e/dnd.mjs'], { count: e2eCount, min: 20 }, { failedOf: e2eFailed });
  // Syntax of the bundle probes (parsed only: no __pycache__ in the tree).
  await step('python probes parse', 'python3', ['-I', '-c', 'import ast, sys\nfor f in sys.argv[1:]: ast.parse(open(f, encoding="utf-8").read(), f)', 'scripts/release/mcp_probe.py', 'scripts/release/old_data_probe.py']);
  // The timing budgets fail under parallel load: everything else in parallel with the load-tolerant
  // scale for the remaining timing assertions, the budgets alone in the perf gate (scripts/release/perf.mjs;
  // on GitHub its own workflow step, so `--no-perf` here).
  const rustOpts = { cwd, env: { ...rustEnv, SOZZINI_TIMING_SCALE: tolerantScale() }, count: cargoCount, min: 900 };
  await stepWithRetry(`Rust tests${release ? ' (release profile)' : ''}`, 'cargo', ['test', '--lib', ...profile, '--', '--skip', RUST_FILTER], rustOpts, {
    failedOf: cargoFailed,
    // Only the failed tests, each by its exact name; all of them must run again.
    retryArgs: (failed) => ['test', '--lib', ...profile, '--', '--exact', ...failed],
    retryOpts: (failed) => ({ ...rustOpts, min: failed.length }),
  });
  if (args.includes('--no-perf')) skipped('performance budgets (perf gate)', '--no-perf');
  else await step('performance budgets (perf gate)', 'node', ['scripts/release/perf.mjs', ...(release ? [] : ['--debug'])], { env: rustEnv, count: perfCount });
  const dirs = matrixDirs();
  if (dirs) {
    await step('import matrix golden test', 'cargo', ['test', '--lib', ...profile, 'modules::tests::matrix::release_import_matrix_golden', '--', '--ignored', '--exact'], {
      cwd,
      env: { ...rustEnv, IMPORT_MATRIX_DIR: dirs.join(delimiter) },
      count: cargoCount,
      min: 1,
    });
  } else if (process.env.SOZZINI_RELEASE_NO_PRIVATE_DOCS === '1') {
    skipped('import matrix golden test', 'SOZZINI_RELEASE_NO_PRIVATE_DOCS=1');
  } else {
    results.push({ name: 'import matrix golden test', ok: false, ms: 0, detail: 'private test documents not found (SOZZINI_TESTFILES)' });
    console.log('release-tests: import matrix golden test … FAILED (private documents not found; set SOZZINI_TESTFILES or SOZZINI_RELEASE_NO_PRIVATE_DOCS=1)');
  }
  summary();
}

/**
 * Holds the app lock (at most one GUI instance on this machine) while `fn` runs; the steps it starts
 * learn so (SOZZINI_APP_LOCK_HELD): ui-flows.mjs, which takes the lock when run on its own, then
 * takes none.
 */
async function withAppLock(fn) {
  const lock = process.env.SOZZINI_APP_LOCK ?? join(homedir(), 'Projekte', 'sozzini-studio-targets', 'app.lock');
  if (!existsSync(dirname(lock))) return fn();
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      console.log(`release-tests: waiting for ${lock}`);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
  const free = () => {
    try {
      rmdirSync(lock);
    } catch {
      /* already gone */
    }
  };
  process.on('exit', free);
  process.env.SOZZINI_APP_LOCK_HELD = lock;
  try {
    return await fn();
  } finally {
    delete process.env.SOZZINI_APP_LOCK_HELD;
    free();
  }
}

async function bundle() {
  const files = args.filter((a) => !a.startsWith('--'));
  if (!files.length) {
    console.error('release-tests: bundle <.app | .dmg | .deb [.AppImage] | setup .exe | .msix>');
    process.exit(2);
  }
  for (const f of files) {
    if (!existsSync(f)) {
      console.error(`release-tests: ${f} not found`);
      process.exit(2);
    }
  }
  const script = (n) => join(ROOT, 'scripts', 'release', n);
  const first = files[0];
  if (/\.(app|dmg)\/?$/.test(first)) {
    if (process.platform !== 'darwin') {
      console.error('release-tests: a macOS bundle is tested on macOS');
      process.exit(2);
    }
    await withAppLock(() => step(`macOS bundle ${basename(first)} (MCP, GUI, data of 0.3.1)`, 'sh', [script('smoke-macos.sh'), resolve(first), '120'], { scrub: SCRUB_BUNDLE }));
  } else if (first.endsWith('.deb')) {
    const appimage = files.find((f) => f.endsWith('.AppImage'));
    const arch = /arm64|aarch64/.test(basename(first)) ? 'arm64' : 'amd64';
    await step(`Linux bundle ${basename(first)}${appimage ? ' + AppImage' : ''} (Docker)`, 'sh', [script('smoke-linux.sh'), resolve(first), appimage ? resolve(appimage) : '-', arch], { scrub: SCRUB_BUNDLE });
  } else if (first.endsWith('.msix')) {
    // The Microsoft Store package: installed test-signed and started from the package, on Windows only.
    if (process.platform !== 'win32') {
      console.error('release-tests: an MSIX package is tested on Windows');
      process.exit(2);
    }
    await step(`Microsoft Store package ${basename(first)} (test-signed install, MCP, GUI, AppData virtualisation)`, 'powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script('smoke-msix.ps1'), resolve(first), '180'], { scrub: SCRUB_BUNDLE });
  } else if (first.endsWith('.exe')) {
    // On Windows itself (CI runner) the setup is installed and started natively, GUI included.
    if (process.platform === 'win32') await step(`Windows setup ${basename(first)} (install, MCP, GUI)`, 'sh', [script('smoke-windows.sh'), resolve(first), '180'], { scrub: SCRUB_BUNDLE });
    else await step(`Windows setup ${basename(first)} (Docker + Wine, MCP)`, 'sh', [script('smoke-windows-wine.sh'), resolve(first)], { scrub: SCRUB_BUNDLE });
  } else {
    console.error(`release-tests: unknown bundle type ${first}`);
    process.exit(2);
  }
  if (results.every((r) => r.ok)) {
    mkdirSync(PASSED, { recursive: true });
    for (const f of files) if (statSync(f).isFile()) writeFileSync(join(PASSED, await sha256(f)), `${basename(f)} ${new Date().toISOString()}\n`);
  }
  summary();
}

/** SHA-256 (hex) of a file, streamed (bundles are about 1 GB). */
export function sha256(file) {
  return new Promise((done, fail) => {
    const h = createHash('sha256');
    createReadStream(file)
      .on('data', (b) => h.update(b))
      .on('end', () => done(h.digest('hex')))
      .on('error', fail);
  });
}

/** "N passed" of scripts/release/ui-flows.mjs (flows, not checks). */
function uiCount(text) {
  const m = /ui-flows: (\d+) passed, (\d+) failed, (\d+) skipped/.exec(text);
  return m ? `${m[1]} passed${m[2] !== '0' ? `, ${m[2]} failed` : ''}${m[3] !== '0' ? `, ${m[3]} skipped` : ''}` : '';
}

async function ui() {
  const content = contentDir();
  const onlyAt = args.indexOf('--only');
  const only = onlyAt >= 0 ? ['--only', args[onlyAt + 1] ?? ''] : [];
  let bin = args.find((a, i) => !a.startsWith('--') && (onlyAt < 0 || i !== onlyAt + 1));
  if (!bin) {
    const target = process.env.CARGO_TARGET_DIR ?? join(ROOT, 'src-tauri', 'target');
    bin = join(target, 'debug', process.platform === 'win32' ? 'sozzini-studio.exe' : 'sozzini-studio');
    // SOZZINI_QA_BUILD=1: the frontend gets the test bridge of the flows (debug builds only, vite.config.ts).
    if (!(await step('debug app with embedded frontend (tauri build --debug --no-bundle)', 'npx', ['tauri', 'build', '--debug', '--no-bundle'], { env: { SOZZINI_QA_BUILD: '1' } }))) summary();
  }
  // Linux without a display (CI runner, SSH): a virtual X server for the window.
  const headless = process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
  const [cmd, cmdArgs] = headless
    ? ['xvfb-run', ['-a', '-s', '-screen 0 1600x1000x24', 'node', join(ROOT, 'scripts/release/ui-flows.mjs'), resolve(bin), ...only]]
    : ['node', [join(ROOT, 'scripts/release/ui-flows.mjs'), resolve(bin), ...only]];
  // A second run starts the app afresh and runs every flow again (later flows build on earlier ones).
  await withAppLock(() => stepWithRetry('feature flows in the app (scripts/release/flows)', cmd, cmdArgs, { env: { SOZZINI_CONTENT_DIR: content }, count: uiCount }, { failedOf: uiFailed }));
  summary();
}

async function updater() {
  await step('updater manifest, signatures, checksums', 'node', [join(ROOT, 'scripts/release/verify-updater.mjs'), ...args]);
  summary();
}

const stages = { source, bundle, ui, updater };
if (!stages[stage] && process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.error('release-tests: stages: source [--debug] | bundle <path…> | ui [<debug binary>] | updater <verify-updater arguments>');
  process.exit(2);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await stages[stage]();
