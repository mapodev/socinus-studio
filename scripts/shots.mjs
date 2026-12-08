#!/usr/bin/env node
/**
 * Makes the README and docs screenshots from the real app (`docs/screenshots/README.md`).
 *
 *   npm run shots                       # every shot of docs/screenshots/shots.json
 *   npm run shots -- --only home-light,wordstudy-dark
 *   npm run shots -- --script my.json --out /tmp/shots --keep-raw
 *
 * Builds the debug app with its own identifier (`de.mapodev.socinusstudio.shots`) and dev port,
 * starts it with a throw-away home folder (fresh profile, demo data from the script) and
 * `SOZZINI_SHOTS=<script>`; the app runs the script itself (`src/app/shots/`), snapshots its
 * windows in-process and quits. The windows stay invisible behind all others and never take the
 * focus, so the desktop can be used meanwhile. Afterwards the PNGs are reduced (pngquant if
 * installed, else ImageMagick) into docs/screenshots/.
 *
 * Needs the content packages (`SOZZINI_CONTENT_DIR` or `content/`) and macOS.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const script = resolve(opt('script', join(root, 'docs/screenshots/shots.json')));
const outDir = resolve(opt('out', join(root, 'docs/screenshots')));
const only = opt('only', '');
const keepRaw = args.includes('--keep-raw');
const PORT = Number(opt('port', '1431'));
const IDENTIFIER = 'de.mapodev.socinusstudio.shots';

if (process.platform !== 'darwin') {
  console.error('shots: screenshots are made on macOS (in-process WebKit snapshots)');
  process.exit(1);
}
if (!existsSync(script)) {
  console.error(`shots: no script ${script}`);
  process.exit(1);
}

const portFree = (port) =>
  new Promise((ok) => {
    const s = createServer().once('error', () => ok(false)).once('listening', () => s.close(() => ok(true)));
    s.listen(port, '127.0.0.1');
  });

async function waitForHttp(url, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`${url} did not answer`);
}

if (!(await portFree(PORT))) {
  console.error(`shots: port ${PORT} is busy (use --port)`);
  process.exit(1);
}

const devUrl = `http://localhost:${PORT}`;
const tauriConfig = JSON.stringify({ identifier: IDENTIFIER, build: { devUrl } });
const targetDir = process.env.CARGO_TARGET_DIR ? resolve(process.env.CARGO_TARGET_DIR) : join(root, 'src-tauri/target');

console.log('shots: building the debug app …');
const build = spawnSync('cargo', ['build', '--manifest-path', join(root, 'src-tauri/Cargo.toml')], {
  stdio: 'inherit',
  env: { ...process.env, TAURI_CONFIG: tauriConfig, CARGO_INCREMENTAL: process.env.CARGO_INCREMENTAL ?? '0' },
});
if (build.status !== 0) process.exit(build.status ?? 1);
const binary = join(targetDir, 'debug/sozzini-studio');

console.log(`shots: dev server on ${devUrl} …`);
const vite = spawn('npx', ['vite', '--port', String(PORT), '--strictPort'], { cwd: root, stdio: 'ignore', detached: true });
const stopVite = () => {
  try {
    process.kill(-vite.pid, 'SIGTERM');
  } catch {
    /* already gone */
  }
};
process.on('exit', stopVite);

const home = mkdtempSync(join(tmpdir(), 'socinus-shots-'));
const raw = join(home, 'raw');
mkdirSync(raw);
let code = 1;
try {
  await waitForHttp(devUrl, 60_000);
  const contentDir = process.env.SOZZINI_CONTENT_DIR ? resolve(process.env.SOZZINI_CONTENT_DIR) : join(root, 'content');
  console.log(`shots: running ${script}${only ? ` (only ${only})` : ''} …`);
  code = await new Promise((done) => {
    const app = spawn(binary, [], {
      cwd: home,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        // Fresh profile: app data, WebKit storage and preferences all live in the temp home.
        HOME: home,
        CFFIXED_USER_HOME: home,
        SOZZINI_CONTENT_DIR: contentDir,
        SOZZINI_SHOTS: script,
        SOZZINI_SHOTS_OUT: raw,
        SOZZINI_SHOTS_ONLY: only,
      },
    });
    const timer = setTimeout(() => {
      console.error('shots: timed out after 20 minutes');
      app.kill('SIGTERM');
    }, 20 * 60_000);
    app.stdout.on('data', (d) => {
      for (const line of String(d).split('\n')) if (line.startsWith('[shots]')) console.log(line);
    });
    app.stderr.on('data', (d) => {
      for (const line of String(d).split('\n')) if (/panic|error/i.test(line) && !/DevTools/.test(line)) console.error(line);
    });
    app.on('exit', (c) => {
      clearTimeout(timer);
      done(c ?? 1);
    });
  });
} finally {
  stopVite();
}

// Cut-outs (`crop` steps leave `<name>.crop` with an ImageMagick geometry), then compositions.
const magick = (...a) => {
  const r = spawnSync('magick', a);
  if (r.status !== 0) throw new Error(`magick ${a.join(' ')}: ${String(r.stderr)}`);
};
for (const name of readdirSync(raw).filter((f) => f.endsWith('.png.crop'))) {
  const png = join(raw, name.slice(0, -'.crop'.length));
  if (existsSync(png)) magick(png, '-crop', readFileSync(join(raw, name), 'utf8').trim(), '+repage', png);
}
const BACKDROP = '#dde1e6';
for (const c of JSON.parse(readFileSync(script, 'utf8')).compose ?? []) {
  const parts = c.from.map((f) => join(raw, f));
  if (!parts.every((p) => existsSync(p))) {
    if (parts.some((p) => existsSync(p))) console.error(`shots: ${c.name} needs ${c.from.join(', ')}`);
    continue;
  }
  // Each window (default: at half size) with a soft shadow, side by side on a plain desktop colour.
  const shadowed = parts.map((p, i) => {
    const out = join(raw, `_compose-${i}.png`);
    magick(p, '-resize', `${c.scale ?? 50}%`, '(', '+clone', '-background', 'black', '-shadow', '35x14+0+8', ')', '+swap', '-background', 'none', '-layers', 'merge', '+repage', out);
    return out;
  });
  magick(...shadowed, '-background', BACKDROP, '-gravity', 'center', '+smush', '36', '-bordercolor', BACKDROP, '-border', '44', '-flatten', join(raw, c.name));
}

// Reduce and copy: palette PNGs (pngquant, else ImageMagick), metadata stripped; `_` = intermediate.
mkdirSync(outDir, { recursive: true });
const pngquant = spawnSync('which', ['pngquant']).status === 0;
let total = 0;
for (const name of readdirSync(raw).filter((f) => f.endsWith('.png') && !f.startsWith('_')).sort()) {
  const src = join(raw, name);
  const dst = join(outDir, name);
  const r = pngquant
    ? spawnSync('pngquant', ['--quality', '80-98', '--speed', '1', '--strip', '--force', '--output', dst, src])
    : spawnSync('magick', [src, '-strip', '-dither', 'None', '-colors', '256', '-define', 'png:compression-level=9', `PNG8:${dst}`]);
  if (r.status !== 0) {
    console.error(`shots: could not reduce ${name}: ${String(r.stderr)}`);
    code = code || 1;
    continue;
  }
  const kb = Math.round(statSync(dst).size / 1024);
  total += kb;
  console.log(`  ${name.padEnd(36)} ${String(kb).padStart(5)} KB`);
}
console.log(`shots: ${Math.round(total / 102.4) / 10} MB in ${outDir}`);
if (keepRaw) console.log(`shots: raw images kept in ${raw}`);
else rmSync(home, { recursive: true, force: true });
process.exit(code);
