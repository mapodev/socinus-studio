/**
 * Whether this machine can run the Live Studio, by the app's own verdict: its window opens and
 * either shows the studio or names what is missing (`src/live/support.ts`). The virtual machines of
 * GitHub lack parts of it (a video or audio encoder, WebGL2); flows with `needs: 'live'` are then
 * reported as skipped with that list. Anywhere else a missing part is a failure: the release is
 * tested on a machine that can go on air (docs/RELEASE.md "Release tests").
 */
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sleep } from './lib.mjs';

/** Feature ids of `src/live/support.ts` and the reasons of `Platform` (src-tauri/src/live/mod.rs). */
export const LIVE_PARTS = ['secureContext', 'getUserMedia', 'videoEncoder', 'audioEncoder', 'h264', 'aac', 'offscreenCanvas', 'webgl2', 'worker', 'audioWorklet'];

/** The parts a notice of the Live Studio window names (only known ids: the text goes to the public log). */
export const partsIn = (text) => {
  const words = new Set(String(text).split(/[^\w]+/));
  return LIVE_PARTS.filter((p) => words.has(p));
};

/**
 * What to do with a flow that needs the Live Studio: run it, skip it with a reason, or fail it.
 * `verdict` as `liveVerdict` gives it; `runner`: a virtual machine of GitHub.
 */
export function liveGate(verdict, runner) {
  if (verdict.state === 'ready') return { run: true };
  const why = verdict.state === 'blocked' ? `no Live Studio on this machine: ${verdict.missing.join(', ') || 'system not supported'}` : 'the Live Studio window did not show';
  return { run: false, skip: runner && verdict.state === 'blocked', why };
}

const KEY = 'qa-live-support';

/** Opens the Live Studio, reads its verdict and closes it: `{ state: 'ready'|'blocked'|'none', missing }`. */
export async function liveVerdict(ctx) {
  const file = join(ctx.qa, 'eval.js');
  const taken = async () => {
    for (let i = 0; i < 40 && existsSync(file); i += 1) await sleep(250);
  };
  const live = async (js) => {
    await taken();
    writeFileSync(file, `@live\n${js}`);
    await taken();
  };
  const read = () => ctx.page(`return localStorage.getItem(${JSON.stringify(KEY)});`).catch(() => null);
  await ctx.page(`localStorage.removeItem(${JSON.stringify(KEY)}); await runAction('live-studio'); return true;`, 60000);
  let answer = null;
  for (let i = 0; i < 60 && !answer; i += 1) {
    await sleep(1000);
    await live(
      `(() => { const b = document.querySelector('.live-blocked[aria-disabled="true"]'); if (b || document.querySelector('.live-studio')) localStorage.setItem(${JSON.stringify(KEY)}, JSON.stringify({ blocked: b ? b.textContent : null })); })();`,
    );
    answer = await read();
  }
  await live(`window.__TAURI_INTERNALS__.invoke('live_close');`);
  await sleep(2000);
  await ctx.page(`localStorage.removeItem(${JSON.stringify(KEY)}); return true;`).catch(() => null);
  if (!answer) return { state: 'none', missing: [] };
  const { blocked } = JSON.parse(answer);
  return blocked === null ? { state: 'ready', missing: [] } : { state: 'blocked', missing: partsIn(blocked) };
}
