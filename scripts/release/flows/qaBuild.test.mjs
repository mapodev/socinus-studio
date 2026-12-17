/**
 * The test bridge of the feature flows (src/app/qa/bridge.ts) is only in QA builds: the frontend
 * built as for a release has neither the bridge nor its `sozzini-qa` listener; the debug build of
 * stage ui (SOZZINI_QA_BUILD=1, TAURI_ENV_DEBUG=true) has both; SOZZINI_QA_BUILD=1 outside a debug
 * build stops the build (vite.config.ts).
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const VITE = join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
const MARKERS = ['sozzini-qa', '__sozziniQa', 'installQaBridge'];
const dirs = [];

function build(env) {
  const out = mkdtempSync(join(tmpdir(), 'qa-build-'));
  dirs.push(out);
  const base = { ...process.env };
  for (const k of ['SOZZINI_QA_BUILD', 'TAURI_ENV_DEBUG']) delete base[k];
  const r = spawnSync(process.execPath, [VITE, 'build', '--outDir', out, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, env: { ...base, ...env }, encoding: 'utf8' });
  return { status: r.status, log: `${r.stdout}${r.stderr}`, out };
}

/** Markers found in the built JavaScript. */
function markers(out) {
  const found = new Set();
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(d, e.name));
      else if (e.name.endsWith('.js')) {
        const text = readFileSync(join(d, e.name), 'utf8');
        for (const m of MARKERS) if (text.includes(m)) found.add(m);
      }
    }
  };
  walk(out);
  return [...found];
}

afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe('release flows: the test bridge is only in QA builds', () => {
  it('a release frontend has no bridge and no listener', () => {
    const r = build({ TAURI_ENV_DEBUG: 'false' });
    expect(r.status, r.log).toBe(0);
    expect(markers(r.out)).toEqual([]);
  }, 300_000);

  it('the debug QA build of stage ui has them', () => {
    const r = build({ SOZZINI_QA_BUILD: '1', TAURI_ENV_DEBUG: 'true' });
    expect(r.status, r.log).toBe(0);
    expect(markers(r.out).sort()).toEqual([...MARKERS].sort());
  }, 300_000);

  it('SOZZINI_QA_BUILD=1 outside a debug build stops the build', () => {
    const r = build({ SOZZINI_QA_BUILD: '1', TAURI_ENV_DEBUG: 'false' });
    expect(r.status).not.toBe(0);
    expect(r.log).toMatch(/debug builds only/);
  }, 300_000);
});
