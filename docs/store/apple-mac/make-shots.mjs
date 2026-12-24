#!/usr/bin/env node
/**
 * Makes the Mac App Store screenshots (`docs/store/apple-mac/screenshots/<lang>/`) from the real app:
 * 2880 × 1800 pixels (16:10, App Store Connect's largest Mac size), nine per language.
 *
 *   node docs/store/apple-mac/make-shots.mjs                          # all 27 shots (EN, DE, PL)
 *   node docs/store/apple-mac/make-shots.mjs --only en-02-split-view
 *
 * The shots are taken like the Microsoft Store images: `docs/store/microsoft/make-shots.mjs` runs the
 * script `shots.json` next to this file (demo show and "no camera" for the Live Studio, the cue of
 * John 17:3, the app lock with `SOZZINI_APP_LOCK`). The script asks for the macOS window chrome
 * (`"platform": "macos"`: the tab bar keeps room for the window buttons) and a window of
 * 1440 × 900 points, which the snapshot gives at 2880 × 1800 on a Retina screen (the app places
 * its windows on the sharpest screen; a shot of another size fails here).
 *
 * The snapshot is taken of the web content, without what macOS draws itself. Workspace windows get
 * their window buttons from the screenshot mode of the app (`src/app/shots/shots.css`, where
 * `trafficLightPosition` puts them). The Live Studio window has a standard title bar, which is added
 * here: 32 points in the dark appearance with the buttons (14 points, 23 points apart, as on
 * macOS 26) and the window title, the content below it (its last 32 points are cut so the image keeps
 * 2880 × 1800).
 *
 * Shot 01 of a language creates its demo documents and shot 09 deletes them, so 06 and 08 need 01.
 * macOS only, with the content packages (`SOZZINI_CONTENT_DIR`) and ImageMagick (`magick`).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const raw = mkdtempSync(join(tmpdir(), 'socinus-mac-shots-'));
const run = spawnSync(process.execPath, [join(here, '../microsoft/make-shots.mjs'), '--script', join(here, 'shots.json'), '--to', raw, ...process.argv.slice(2)], {
  stdio: 'inherit',
});

const W = 2880;
const H = 1800;
/** Fill and rim of close, minimise and zoom (active window). */
const BUTTONS = [
  ['#ff5f57', '#e2463f'],
  ['#febc2e', '#e1a116'],
  ['#28c840', '#14ae29'],
];
const FONT = '/System/Library/Fonts/SFNS.ttf';

/** ImageMagick draw arguments for the three buttons, centres in pixels. */
const buttons = (x, y, gap) =>
  BUTTONS.flatMap(([fill, rim], i) => ['-fill', fill, '-stroke', rim, '-strokewidth', '1', '-draw', `circle ${x + i * gap},${y} ${x + i * gap + 13.5},${y}`]);

function magick(...a) {
  const r = spawnSync('magick', a);
  if (r.status !== 0) throw new Error(`magick: ${String(r.stderr)}`);
  return String(r.stdout);
}

let failed = run.status !== 0;
for (const lang of existsSync(raw) ? readdirSync(raw) : []) {
  const dir = join(here, 'screenshots', lang);
  mkdirSync(dir, { recursive: true });
  for (const name of readdirSync(join(raw, lang)).filter((f) => f.endsWith('.png'))) {
    const src = join(raw, lang, name);
    const size = magick(src, '-format', '%wx%h', 'info:');
    if (size !== `${W}x${H}`) {
      console.error(`make-shots: ${lang}/${name} is ${size}, not ${W}x${H} (no Retina screen?); not kept`);
      failed = true;
      continue;
    }
    const chrome = name.includes('live-studio')
      ? // Title bar (dark appearance): highlight line, bar, buttons, title; then the content.
        [
          '(',
          '-size', `${W}x64`, 'xc:#1e1e1e',
          '-fill', '#4b4b4b', '-draw', `rectangle 0,0 ${W - 1},0`,
          '-fill', '#353535', '-draw', `rectangle 0,1 ${W - 1},1`,
          ...buttons(32, 32, 46),
          '-stroke', 'none', '-fill', '#dfdfdf', '-font', FONT, '-pointsize', '26', '-annotate', '+168+41', 'Socinus Studio – Live',
          ')',
          '(', src, '-crop', `${W}x${H - 64}+0+0`, '+repage', ')',
          '-append',
        ]
      : [src];
    magick(...chrome, '-alpha', 'off', '-strip', '-dither', 'None', '-colors', '256', '-define', 'png:compression-level=9', `PNG8:${join(dir, name)}`);
    console.log(`make-shots: ${lang}/${name}`);
  }
}
rmSync(raw, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
