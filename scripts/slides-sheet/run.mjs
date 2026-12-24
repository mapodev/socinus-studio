#!/usr/bin/env node
/**
 * QA sheets of the portrait (9:16) slide layout (docs/livestream/PLAN.md §13.5, package S2): Vite
 * serves `sheet.ts`, Playwright opens it in headless WebKit (the engine of the macOS app) or
 * Chromium (close to WebView2), the page paints every sample and limit slide in every theme with
 * the app's own `drawSlide` and bundled fonts, and this script writes the PNGs. Runs in its own
 * browser process, never on the desktop; no Tauri, no content package, no work text.
 *
 *   node scripts/slides-sheet/run.mjs --out <dir> [--browser webkit|chromium]
 *
 * Needs the browser once: `npx playwright install webkit chromium`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer as netServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const out = opt('out', '');
const browserName = opt('browser', 'webkit');
if (!out || !['webkit', 'chromium'].includes(browserName)) {
  console.error('slides-sheet: node scripts/slides-sheet/run.mjs --out <dir> [--browser webkit|chromium]');
  process.exit(2);
}

const freePort = () =>
  new Promise((ok, fail) => {
    const s = netServer().once('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

const playwright = await import('playwright');
const { createServer } = await import('vite');
const port = await freePort();
const server = await createServer({
  root: ROOT,
  configFile: join(ROOT, 'vite.config.ts'),
  logLevel: 'warn',
  server: { host: '127.0.0.1', port, strictPort: true, hmr: false },
});
let browser = null;
try {
  await server.listen();
  browser = await playwright[browserName].launch();
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.error(`slides-sheet: page error ${e.name}`));
  await page.goto(`http://127.0.0.1:${port}/scripts/slides-sheet/index.html`);
  await page.waitForFunction(() => window.__sheetsDone === true || typeof window.__sheetsError === 'string', null, { timeout: 300_000 });
  const error = await page.evaluate(() => window.__sheetsError ?? null);
  if (error) throw new Error(`sheet page: ${error}`);
  const names = await page.evaluate(() => Object.keys(window.__sheets ?? {}));
  for (const name of names) {
    const url = await page.evaluate((n) => window.__sheets[n], name);
    const file = join(out, `${name}.png`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'));
  }
  console.log(`slides-sheet: ${names.length} images in ${out} (${browserName})`);
} finally {
  await browser?.close();
  await server.close();
}
