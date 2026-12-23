/**
 * Live Studio session end without its page (QA round 1, docs/livestream/STUDIO.md "Session end
 * without the Live window", Rust `live/watchdog.rs`).
 *
 *  - reload: a recording without a stream runs, the Live window reloads; Rust ends the session at
 *    once, the reloaded Live Studio and the workspace window both say why, the recording file is
 *    finished (fragmented MP4 that ends with its `mfra` box; decodable without errors when ffmpeg
 *    is on the machine) and a new recording starts right away (no "already live").
 * Snapshots (`live-session-ended.png`, `live-session-ended-main.png`) go to the work folder.
 *
 * The Live window cannot send the QA hook's result event (its capabilities only listen), so its
 * scripts leave their answer in local storage, which the window `main` shares and reads. The web
 * view keeps local storage outside the throw-away home: the flow removes its key again.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PAGE_HELPERS, sleep, WAIT_SCALE } from './lib.mjs';

const MAC = ['darwin'];
const ANSWER = `sozzini.qa.livesession.${Date.now().toString(36)}`;
const RELOADED = /Live Studio was reloaded|Live-Studio wurde neu geladen|zostało ponownie załadowane/;

let seq = 0;

/** Writes a QA hook script and waits until the hook took it. */
async function hook(ctx, text) {
  const file = join(ctx.qa, 'eval.js');
  for (let i = 0; i < 40 && existsSync(file); i += 1) await sleep(250);
  writeFileSync(file, text);
  for (let i = 0; i < 40 && existsSync(file); i += 1) await sleep(250);
}

/** Evaluates an async function body in the Live window and returns its JSON result. */
async function live(ctx, body, timeoutMs = 60000) {
  const id = ++seq;
  await hook(
    ctx,
    `@live\n(async () => {
      const put = (v) => localStorage.setItem(${JSON.stringify(ANSWER)}, JSON.stringify({ id: ${id}, ...v }));
      ${PAGE_HELPERS}
      try { put({ ok: true, value: await (async () => { ${body} })() }); }
      catch (e) { put({ ok: false, error: String(e && e.message || e) }); }
    })();`,
  );
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs * WAIT_SCALE) {
    await sleep(400);
    const text = await ctx.page(`return localStorage.getItem(${JSON.stringify(ANSWER)});`, 10000).catch(() => null);
    if (!text) continue;
    const r = JSON.parse(text);
    if (r.id !== id) continue;
    if (!r.ok) throw new Error(`Live window: ${r.error}`);
    return r.value;
  }
  throw new Error('no answer from the Live window');
}

/** A snapshot of a window (QA hook, macOS) into the work folder; true when written. */
async function snap(ctx, name, label) {
  const shot = join(ctx.work, name);
  for (let i = 0; i < 4; i += 1) {
    writeFileSync(join(ctx.qa, 'snap.txt'), `${label ? `@${label}\n` : ''}${shot}\n`);
    for (let j = 0; j < 12; j += 1) {
      await sleep(500);
      if (existsSync(shot) && statSync(shot).size > 0) return true;
    }
  }
  return false;
}

/** Live-window snippet: starts a recording without a stream. */
const RECORD = `
  await waitFor(() => document.querySelector('.live-studio'), 60000, 'studio');
  // The controls dock's record button, or the recording dock's start button.
  const b = await waitFor(() => { const x = document.querySelector('.live-controls-record[aria-pressed="false"]') ?? document.querySelector('.live-record-start'); return x && !x.disabled ? x : null; }, 45000, 'record button');
  click(b);
  for (let i = 0; i < 60; i += 1) {
    await sleep(500);
    if ((await invoke('live_record_status').catch(() => null))?.state === 'recording') return true;
  }
  // What the session says (state, reason, writer error; no paths) and what the studio shows.
  const st = await invoke('live_record_status').catch((e) => ({ failed: String(e).slice(0, 80) }));
  const note = document.querySelector('.live-message')?.textContent?.slice(0, 80) ?? null;
  throw new Error('not recording: ' + JSON.stringify({ state: st?.state ?? null, reason: st?.reason ?? null, error: st?.error ?? st?.failed ?? null, note }));`;

/** The recordings in the throw-away home's video folder. */
function recordings(ctx) {
  const dir = join(ctx.home, 'Movies', 'Socinus Studio');
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.mp4')).map((f) => join(dir, f)) : [];
}

/** Recordings of earlier flows of the run (live-studio records one for its stats dock). */
let earlier = new Set();

/** Top-level MP4 boxes of `file`, or null when they do not fill the file exactly. */
function boxes(file) {
  const b = readFileSync(file);
  const out = [];
  for (let at = 0; at < b.length; ) {
    if (at + 8 > b.length) return null;
    let size = b.readUInt32BE(at);
    const type = b.toString('latin1', at + 4, at + 8);
    if (size === 1) size = Number(b.readBigUInt64BE(at + 8));
    if (size < 8 || at + size > b.length) return null;
    out.push(type);
    at += size;
  }
  return out;
}

export default {
  area: 'live-session',
  covers: { panels: [], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'a reload of the Live window ends its recording session and says so',
      platforms: MAC,
      needs: 'live',
      steps: [
        {
          name: 'a recording without a stream runs, the Live window reloads',
          async run(ctx) {
            earlier = new Set(recordings(ctx));
            await ctx.page(`await runAction('live-studio'); return true;`);
            ctx.check('the recording starts', (await live(ctx, RECORD, 120000)) === true);
            await sleep(6000);
            await hook(ctx, '@live\nlocation.reload()');
            let text = '';
            for (let i = 0; i < 30 && !RELOADED.test(text); i += 1) {
              await sleep(500);
              text = await ctx.page('return document.body.innerText;', 10000).catch(() => '');
            }
            ctx.check('the workspace window says the broadcast ended because the Live Studio reloaded', RELOADED.test(text));
            ctx.check('snapshot of the workspace notice', await snap(ctx, 'live-session-ended-main.png'));
            const r = await live(
              ctx,
              `await waitFor(() => document.querySelector('.live-studio'), 60000, 'studio');
              await sleep(1500);
              return { message: document.querySelector('.live-message')?.textContent ?? '', status: await invoke('live_status') };`,
              90000,
            );
            ctx.check('the reloaded Live Studio says why the session ended', RELOADED.test(r.message), { message: r.message.length });
            ctx.check('no session is left running', r.status === null);
            ctx.check('snapshot of the reloaded Live Studio', await snap(ctx, 'live-session-ended.png', 'live'));
          },
        },
        {
          name: 'the recording is finished and a new one starts at once',
          async run(ctx) {
            await sleep(3000);
            const files = recordings(ctx).filter((f) => !earlier.has(f));
            ctx.check('one recording file', files.length === 1, { files: files.length });
            const list = files.length ? boxes(files[0]) : null;
            ctx.check('the file is whole fragments and ends with its index (mfra)', !!list && list.includes('moov') && list.includes('moof') && list.at(-1) === 'mfra', { boxes: list?.slice(-3) });
            if (files.length && spawnSync('ffmpeg', ['-version']).status === 0) {
              const d = spawnSync('ffmpeg', ['-v', 'error', '-i', files[0], '-f', 'null', '-'], { encoding: 'utf8' });
              ctx.check('ffmpeg decodes it without an error', d.status === 0 && `${d.stdout}${d.stderr}`.trim() === '', { status: d.status });
            }
            ctx.check('a new recording starts (no "already live")', (await live(ctx, RECORD, 120000)) === true);
            const stopped = await live(ctx, `click(document.querySelector('.live-controls-record[aria-pressed="true"]') ?? document.querySelector('.live-record-stop')); for (let i = 0; i < 40 && (await invoke('live_status')) !== null; i += 1) await sleep(500); return await invoke('live_status');`);
            ctx.check('it stops again', stopped === null);
            await ctx.page(`localStorage.removeItem(${JSON.stringify(ANSWER)}); return true;`).catch(() => null);
          },
        },
      ],
    },
  ],
};
