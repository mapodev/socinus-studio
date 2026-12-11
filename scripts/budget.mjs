#!/usr/bin/env node
/**
 * Performance budget suite (FEATURES D5/B03, milestone 0.7): `npm run budget`.
 *
 * 1. Backend: runs the Rust budget tests (`src-tauri/src/budget.rs`, real content package) and
 *    collects their `BUDGET|case|median|max|limit` lines.
 * 2. Cold start: builds the dev app once, serves the frontend with Vite and launches the app
 *    `--runs` times (default 5, after one untimed warm-up launch). Each launch reports its startup
 *    stages on stdout (`commands/perf.rs`) and quits as soon as the first chapter is on screen.
 *    The time from spawning the process to `chapter-ready` is the cold start; the median counts.
 *
 * Prints one table; exits with 1 if a median is over its budget. The app runs under its own
 * identifier (`de.mapodev.socinusstudio.budget`), so it never touches the real user data and
 * never hands over to a running Socinus Studio.
 *
 * The app lock (directory lock, one app instance on the machine) is taken before anything starts
 * and released at the end, on errors and on signals. `SOZZINI_APP_LOCK` names the lock directory
 * (default: the shared agent lock on the maintainer's machine, if present; otherwise no lock);
 * `--lock-timeout MIN` (default 60).
 *
 * Options: --runs N, --port P (default 1469), --skip-backend, --skip-cold.
 * Environment: SOZZINI_CONTENT_DIR (content package), CARGO_TARGET_DIR (shared target dir).
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { acquireLock } from './applock.mjs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tauriDir = join(root, 'src-tauri');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const RUNS = Math.max(1, Number(opt('--runs', '5')));
const PORT = Number(opt('--port', '1469'));
const COLD_START_LIMIT = 1500;
const IDENTIFIER = 'de.mapodev.socinusstudio.budget';
const rows = [];
let failed = false;

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

function backend() {
  console.log('» backend budget tests (cargo test --lib budget::tests)…');
  const r = spawnSync('cargo', ['test', '--lib', 'budget::tests', '--', '--nocapture', '--test-threads=1'], {
    cwd: tauriDir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const lines = (r.stdout ?? '').split('\n').filter((l) => l.includes('BUDGET|'));
  for (const line of lines) {
    const [, name, med, max, limit] = line.slice(line.indexOf('BUDGET|')).split('|');
    rows.push({ name, median: Number(med), max: Number(max), limit: Number(limit) });
  }
  if (r.status !== 0) {
    failed = true;
    console.error((r.stdout ?? '').split('\n').filter((l) => /panicked|FAILED|over budget/.test(l)).join('\n'));
  }
  if (lines.length === 0) console.warn('  no BUDGET lines: no content package or key material? (SOZZINI_CONTENT_DIR)');
}

async function waitForHttp(url, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`${url} did not answer within ${ms} ms`);
}

/** One launch: resolves with the stage times in ms since spawn. */
function launch(binary) {
  return new Promise((resolveRun, reject) => {
    const t0 = performance.now();
    const spawnedAt = Date.now();
    const child = spawn(binary, [], {
      cwd: tauriDir,
      env: { ...process.env, SOZZINI_BUDGET: '1', SOZZINI_BUDGET_EXIT: '1' },
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const stages = {};
    let buffer = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('no readable chapter within 60 s'));
    }, 60_000);
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        const m = /^STARTUP\|([a-z-]+)\|(\d+)/.exec(line);
        if (!m) continue;
        stages[m[1]] = Number(m[2]) - spawnedAt;
        if (m[1] === 'chapter-ready') stages['chapter-ready'] = performance.now() - t0;
      }
    });
    child.on('exit', () => {
      clearTimeout(timer);
      if (stages['chapter-ready'] == null) reject(new Error('app exited before a chapter was readable'));
      else resolveRun(stages);
    });
  });
}

async function coldStart() {
  console.log('» building the dev app (cargo build)…');
  const config = JSON.stringify({ identifier: IDENTIFIER, build: { devUrl: `http://localhost:${PORT}` } });
  const build = spawnSync('cargo', ['build', '--bin', 'sozzini-studio'], {
    cwd: tauriDir,
    env: { ...process.env, TAURI_CONFIG: config },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  if (build.status !== 0) throw new Error('cargo build failed');
  const target = process.env.CARGO_TARGET_DIR ? resolve(process.env.CARGO_TARGET_DIR) : join(tauriDir, 'target');
  const binary = join(target, 'debug', process.platform === 'win32' ? 'sozzini-studio.exe' : 'sozzini-studio');
  if (!existsSync(binary)) throw new Error(`binary missing: ${binary}`);

  console.log(`» serving the frontend on port ${PORT} (vite)…`);
  const vite = spawn('npx', ['vite', '--port', String(PORT), '--strictPort'], { cwd: root, stdio: 'ignore', detached: process.platform !== 'win32' });
  const stopVite = () => {
    try {
      if (process.platform === 'win32') vite.kill();
      else process.kill(-vite.pid, 'SIGTERM');
    } catch {
      /* already gone */
    }
  };
  process.on('exit', stopVite);
  try {
    await waitForHttp(`http://localhost:${PORT}/`, 30_000);
    console.log('» warm-up launch (not counted)…');
    const warm = await launch(binary);
    console.log(`  warm-up: ${Math.round(warm['chapter-ready'])} ms`);
    const runs = [];
    for (let i = 0; i < RUNS; i++) {
      const r = await launch(binary);
      console.log(`  run ${i + 1}: ${Math.round(r['chapter-ready'])} ms`);
      runs.push(r);
    }
    // Every stage reported by the app, in the order of their median time.
    const stagesInOrder = [...new Set(runs.flatMap((r) => Object.keys(r)))].sort(
      (a, b) => median(runs.map((r) => r[a] ?? Infinity)) - median(runs.map((r) => r[b] ?? Infinity)),
    );
    for (const stage of stagesInOrder) {
      const xs = runs.map((r) => r[stage]).filter((x) => x != null);
      if (xs.length === 0) continue;
      const isTotal = stage === 'chapter-ready';
      rows.push({
        name: isTotal ? `cold start → readable chapter (median of ${xs.length})` : `  stage ${stage}`,
        median: median(xs),
        max: Math.max(...xs),
        limit: isTotal ? COLD_START_LIMIT : null,
      });
    }
  } finally {
    stopVite();
  }
}

function printTable() {
  const head = ['case', 'median ms', 'max ms', 'budget ms', ''];
  const body = rows.map((r) => {
    const over = r.limit != null && r.median > r.limit;
    if (over) failed = true;
    return [r.name, r.median.toFixed(1), r.max.toFixed(1), r.limit != null ? String(r.limit) : '', r.limit == null ? '' : over ? 'OVER' : 'ok'];
  });
  const widths = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i].length)));
  const fmt = (cells) => cells.map((c, i) => (i === 0 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join('  ');
  console.log('\n' + fmt(head));
  console.log(widths.map((w) => '-'.repeat(w)).join('  '));
  for (const b of body) console.log(fmt(b));
}

const lockDir = process.env.SOZZINI_APP_LOCK ?? (existsSync('/Users/mapo/Projekte/sozzini-studio-targets') ? '/Users/mapo/Projekte/sozzini-studio-targets/app.lock' : null);
let releaseLock = () => {};
try {
  if (lockDir && !args.includes('--skip-cold')) {
    releaseLock = await acquireLock(lockDir, {
      timeoutMs: Number(opt('--lock-timeout', '60')) * 60_000,
      onWait: (d) => console.log(`» waiting for the app lock ${d} …`),
    });
  }
  if (!args.includes('--skip-backend')) backend();
  if (!args.includes('--skip-cold')) await coldStart();
} catch (e) {
  failed = true;
  console.error(String(e instanceof Error ? e.message : e));
} finally {
  releaseLock();
}
printTable();
process.exit(failed ? 1 : 0);
