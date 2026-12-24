#!/usr/bin/env node
/**
 * Release tests, stage `ui` (docs/RELEASE.md, "Release tests"): feature flows in the real app,
 * driven in-process through the QA hook of debug builds (`src-tauri/src/qahook.rs`,
 * SOZZINI_QA_DIR) — scripts evaluated in the window, a Finder drop through the real web-view drag
 * path (macOS), never synthetic desktop input.
 *
 *   node scripts/release/ui-flows.mjs <debug binary of sozzini-studio> [--only <area>[,<area>…]]
 *
 * SOZZINI_UI_FLOW=<text> runs only the flows whose name contains it (one flow of a long area).
 *
 * Build the binary with `npx tauri build --debug --no-bundle` (the frontend is embedded; release
 * builds have no QA hook). The app runs with a throw-away home of its own (macOS, Linux; on macOS
 * also for WebKit storage, the keychain and preferences, flows/lib.mjs `App.isolate`) or with the
 * debug build's own folders moved aside (Windows), so it never sees the user's data nor that of an
 * earlier run; SOZZINI_CONTENT_DIR names the content package. One app instance on the machine: the
 * run holds the app lock (scripts/applock.mjs; SOZZINI_APP_LOCK, default
 * ~/Projekte/sozzini-studio-targets/app.lock where that folder exists) and waits while another
 * instance has it (SOZZINI_APP_LOCK_WAIT_MIN, default 360); under scripts/release-tests.mjs, which
 * holds it for both runs (SOZZINI_APP_LOCK_HELD), it takes none.
 *
 * The flows live in scripts/release/flows/<area>.mjs (order: flows/index.mjs). Each file exports
 * { area, covers: { panels, mcp }, shallow, flows: [{ name, platforms?, needs?, steps: [{ name, run }] }] }.
 * A step calls `ctx.check(name, ok, detail, why)`: `why` (optional) holds facts without app text
 * (lib.mjs publicFacts) that the public CI log prints under a failed check. A step that throws
 * fails its flow and skips the rest of that flow; the public log names how it threw (lib.mjs
 * thrownFacts: a wait that timed out, a page error's type). The summary lists every flow as PASS,
 * FAIL or SKIP (platform). The gate scripts/release/flows/coverage.test.mjs (stage source) checks
 * that every panel and MCP tool is covered by a flow.
 */
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { acquireLock } from '../applock.mjs';
import { App, QUIET, errorSignature, publicFacts, thrownFacts } from './flows/lib.mjs';
import { FLOW_FILES } from './flows/index.mjs';
import { liveGate, liveVerdict } from './flows/live-support.mjs';

const argv = process.argv.slice(2);
const onlyAt = argv.indexOf('--only');
const only = onlyAt >= 0 ? (argv[onlyAt + 1] ?? '').split(',') : null;
const bin = argv.find((a, i) => !a.startsWith('--') && (onlyAt < 0 || i !== onlyAt + 1));
const flowFilter = process.env.SOZZINI_UI_FLOW?.toLowerCase() || null;
if (!bin || !existsSync(bin)) {
  console.error('ui-flows: node scripts/release/ui-flows.mjs <debug binary> [--only <area>,…]');
  process.exit(2);
}
const content = process.env.SOZZINI_CONTENT_DIR;
if (!content || !existsSync(join(content, 'bible.szdb'))) {
  console.error('ui-flows: SOZZINI_CONTENT_DIR must name the content package');
  process.exit(2);
}

// At most one app instance on this machine (parallel runs collided): wait for the app lock.
const lockDir = process.env.SOZZINI_APP_LOCK ?? join(homedir(), 'Projekte', 'sozzini-studio-targets', 'app.lock');
if (process.env.SOZZINI_APP_LOCK_HELD === lockDir) {
  console.log(`ui-flows: the app lock ${lockDir} is held by the caller`);
} else if (existsSync(dirname(lockDir))) {
  const waitMin = Number(process.env.SOZZINI_APP_LOCK_WAIT_MIN) || 360;
  const t0 = Date.now();
  let still = null;
  // Released by process.exit (finish); the signals end in finish too, so the app is gone first.
  await acquireLock(lockDir, {
    timeoutMs: waitMin * 60_000,
    pollMs: 15_000,
    signals: false,
    onWait: (d) => {
      console.log(`ui-flows: waiting for the app lock ${d} (another app instance runs) …`);
      still = setInterval(() => console.log(`ui-flows: still waiting for the app lock (${Math.round((Date.now() - t0) / 60_000)} min)`), 300_000);
    },
  }).finally(() => clearInterval(still));
  if (Date.now() - t0 > 1000) console.log(`ui-flows: got the app lock after ${Math.round((Date.now() - t0) / 1000)} s`);
} else {
  console.log(`ui-flows: no app lock (${dirname(lockDir)} does not exist)`);
}

// Physical path (macOS: /var → /private/var) so the dropped path is the one the app sees.
const work = realpathSync(mkdtempSync(join(tmpdir(), 'ui-flows-')));
const home = join(work, 'home');
const qa = join(work, 'qa');
mkdirSync(qa, { recursive: true });
mkdirSync(home, { recursive: true });

const app = new App({ bin, content, home, qa });

/** Results per flow: { area, flow, status: 'pass'|'fail'|'skip', checks, failed: [], facts: Map<check, public facts>, why: skip reason }. */
const results = [];
let current = null;
const failures = [];
/** Signatures of the app-log errors that failed checks (errorSignature), with their count. */
const errorKinds = new Map();

function check(name, ok, detail, why) {
  const full = current ? `${current.area} › ${current.flow} › ${name}` : name;
  const shown = detail === undefined ? '' : typeof detail === 'string' ? detail : JSON.stringify(detail);
  console.log(`ui-flows:   ${name}: ${ok ? 'OK' : 'FAILED'}${!ok && shown && !QUIET ? ` - ${shown}` : ''}`);
  // In CI the detail goes on its own line: it stays in the log file on the runner, the public
  // tail (scripts/release-tests.mjs) keeps only the `ui-flows:` lines.
  if (!ok && shown && QUIET) console.log(`    detail: ${shown.slice(0, 2000)}`);
  if (current) current.checks += 1;
  if (!ok) {
    failures.push(full);
    if (current) current.failed.push(name);
    const facts = publicFacts(why);
    if (current && facts) current.facts.set(name, facts);
    if (facts) console.log(`ui-flows:     why: ${facts}`.slice(0, 190));
    if (Array.isArray(detail)) for (const e of detail) if (typeof e === 'string' && errorSignature(e)) errorKinds.set(errorSignature(e), (errorKinds.get(errorSignature(e)) ?? 0) + 1);
  }
  return ok;
}

/** What a step gets. */
const ctx = {
  app,
  work,
  home,
  qa,
  content,
  bin,
  platform: process.platform,
  check,
  /** Evaluates an async function body in the window (helpers: flows/lib.mjs PAGE_HELPERS). */
  page: (body, timeoutMs) => app.evaluate(body, timeoutMs),
  /** Shared between flows (e.g. the dropped document of the import flows). */
  shared: {},
  /** Quits and starts the app again; throws when it does not show a chapter. */
  async restart(label) {
    await app.quit();
    const ok = await app.start();
    check(`${label}: the reader shows a chapter`, ok, app.out.split('\n').slice(-15).join('\n'));
    if (!ok) throw new Error('the app did not start');
  },
};

let finished = false;
let startedOnce = false;
async function finish() {
  if (finished) return;
  finished = true;
  await app.quit();
  // macOS: the app kept its WebKit storage in this run's home (CFFIXED_USER_HOME, flows/lib.mjs isolate).
  if (process.platform === 'darwin' && startedOnce) check("isolation: the web view's storage stayed in the run's home", existsSync(join(home, 'Library', 'WebKit')));
  await app.restore();
  try {
    rmSync(work, { recursive: true, force: true });
  } catch (e) {
    console.log(`ui-flows: could not remove ${work}: ${e.message}`);
  }
  const count = (s) => results.filter((r) => r.status === s).length;
  console.log('\nui-flows: summary');
  for (const r of results) {
    const tag = r.status === 'pass' ? 'PASS' : r.status === 'fail' ? 'FAIL' : 'SKIP';
    const what = r.status === 'skip' ? r.why : `${r.checks} checks${r.failed.length ? `, failed: ${r.failed.join('; ')}` : ''}`;
    console.log(`ui-flows:   ${tag}  ${`${r.area} › ${r.flow}`.padEnd(52)} ${what}`);
  }
  // The public CI log keeps only the last lines, each cut at 200 characters: name every failed
  // check on a line of its own, after the table, so none is cut off.
  for (const r of results.filter((x) => x.status === 'fail')) {
    console.log(`ui-flows: FAIL ${r.area} › ${r.flow}`.slice(0, 190));
    for (const c of r.failed) {
      console.log(`ui-flows:   ✗ ${c}`.slice(0, 190));
      // Facts without app text (ctx.check's `why`): what the failed check saw.
      if (r.facts.has(c)) console.log(`ui-flows:     why: ${r.facts.get(c)}`.slice(0, 190));
    }
  }
  // The public CI log keeps only the last lines and no details: name what the error checks saw
  // (target and command or error type, never a message) where it is kept.
  if (errorKinds.size) {
    const kinds = [...errorKinds.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ×${n}`);
    console.log(`ui-flows: logged errors: ${kinds.join(', ')}`.slice(0, 190));
  }
  console.log(`ui-flows: ${count('pass')} passed, ${count('fail')} failed, ${count('skip')} skipped`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const rows = results.map((r) => `| ${r.area} | ${r.flow} | ${r.status.toUpperCase()} | ${r.status === 'skip' ? r.why : r.checks} |`);
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n### UI flows (${process.platform})\n\n| Area | Flow | Result | Checks |\n|---|---|---|---:|\n${rows.join('\n')}\n`);
  }
  console.log(`ui-flows: ${failures.length ? `FAILED: ${failures.join(', ')}` : 'PASSED'}`);
  process.exit(failures.length ? 1 : 0);
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => void finish());

// ---------------------------------------------------------------------------------------------

const files = [];
for (const f of FLOW_FILES) files.push((await import(`./flows/${f}`)).default);
// A misspelt area or flow name would run nothing and still end with PASSED.
const unknown = (only ?? []).filter((area) => !files.some((f) => f.area === area));
const chosen = files.filter((f) => !only || only.includes(f.area)).flatMap((f) => f.flows);
if (unknown.length || (flowFilter && !chosen.some((flow) => flow.name.toLowerCase().includes(flowFilter)))) {
  console.error(unknown.length ? `ui-flows: no area ${unknown.join(', ')}; there are ${files.map((f) => f.area).join(', ')}` : `ui-flows: no flow with "${flowFilter}" in its name`);
  process.exit(2);
}

try {
  app.isolate();
} catch (e) {
  check('isolation: the run has a home of its own', false, e.message);
  await finish();
}
const started = await app.start();
check('first start: the reader shows a chapter', started, app.out.split('\n').slice(-15).join('\n'));
startedOnce = started;
if (!started) await finish();

/** Controls without a style of the app, seen in the main window after any step: control → first place. */
const unstyled = new Map();

/** What to do with flows that need the Live Studio (flows/live-support.mjs); asked before the first. */
let live = null;

for (const file of files) {
  if (only && !only.includes(file.area)) continue;
  for (const flow of file.flows) {
    if (flowFilter && !flow.name.toLowerCase().includes(flowFilter)) continue;
    const r = { area: file.area, flow: flow.name, status: 'pass', checks: 0, failed: [], facts: new Map(), why: '' };
    results.push(r);
    if (flow.platforms && !flow.platforms.includes(process.platform)) {
      r.status = 'skip';
      r.why = `only on ${flow.platforms.join(', ')}`;
      console.log(`ui-flows: ${file.area} › ${flow.name}: skipped (${r.why})`);
      continue;
    }
    if (flow.needs === 'live') {
      live ??= liveGate(await liveVerdict(ctx).catch(() => ({ state: 'none', missing: [] })), process.env.GITHUB_ACTIONS === 'true');
      if (live.skip) {
        r.status = 'skip';
        r.why = live.why;
        console.log(`ui-flows: ${file.area} › ${flow.name}: skipped (${r.why})`);
        continue;
      }
    }
    console.log(`ui-flows: ${file.area} › ${flow.name}`);
    current = r;
    if (flow.needs === 'live' && !check('this machine runs the Live Studio', live.run, live.why)) {
      r.status = 'fail';
      current = null;
      continue;
    }
    for (const step of flow.steps) {
      if (!app.running()) {
        check(step.name, false, 'the app is not running');
        break;
      }
      try {
        await step.run(ctx);
        for (const c of await ctx.page('return unstyledControls();').catch(() => [])) if (!unstyled.has(c)) unstyled.set(c, `${file.area} › ${flow.name} › ${step.name}`);
      } catch (e) {
        // The public log learns how it threw (a wait that timed out names its label), not the message.
        check(step.name, false, e.message, thrownFacts(e));
        break;
      }
    }
    if (r.failed.length) r.status = 'fail';
    current = null;
  }
}

if (results.some((r) => r.status !== 'skip')) {
  const r = { area: 'look', flow: 'every control has a style of the app', status: 'pass', checks: 0, failed: [], facts: new Map(), why: '' };
  results.push(r);
  console.log(`ui-flows: ${r.area} › ${r.flow}`);
  current = r;
  const list = [...unstyled].map(([control, place]) => `${control} (${place})`);
  check('no button, field or list seen in the flows keeps the web view’s default look', list.length === 0, list, { controls: list.length });
  for (const line of list) console.log(`ui-flows:     unstyled: ${line}`);
  if (r.failed.length) r.status = 'fail';
  current = null;
}

await finish();
