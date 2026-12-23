/**
 * Stability of the Live Studio on air (QA round 1, docs/livestream/STUDIO.md "An output stopped
 * while live"; macOS, QA build):
 *  - the Live Studio opens with its compositor;
 *  - a recording without a stream runs; the compositor then loses its GPU context (QA hook
 *    `LiveEngine.qaLoseContext`, as when a projector switches the GPU): a new engine continues the
 *    recording with the same clock (QA1 #3) instead of ending it; the recording keeps encoding and
 *    stops normally, its file covering the time before and after the loss.
 * The Live Studio cannot emit events: its scripts report through `log_write` (URL-encoded JSON, so
 * the log's quote scrubbing leaves it alone), read back in the window `main` with `log_entries`.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sleep } from './lib.mjs';

const MAC = ['darwin'];

/** Helpers of the Live Studio's scripts: its store (from the React tree), clicks, waits. */
const LIVE = `
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const store = (() => {
    const el = document.querySelector('.live-studio');
    if (!el) return null;
    const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
    for (let f = el[key]; f; f = f.return) { const v = f.memoizedProps && f.memoizedProps.value; if (v && typeof v.getState === 'function' && v.getState().show) return v; }
    return null;
  })();
  const S = () => store.getState();
  const click = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  const waitFor = async (fn, ms, what) => { const until = Date.now() + ms; for (;;) { const v = fn(); if (v) return v; if (Date.now() > until) throw new Error('timeout: ' + what); await sleep(100); } };
`;

let seq = 0;

/** Runs `body` in the Live Studio and returns its JSON value (through the app log). */
async function live(ctx, body, { timeoutMs = 30000 } = {}) {
  const id = `${Date.now().toString(36)}${++seq}`;
  const js = `@live
(async () => {
  const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args ?? {});
  const send = (p) => invoke('log_write', { level: 'info', kind: 'qa', message: 'QA${id}:' + encodeURIComponent(JSON.stringify(p)).replace(/'/g, '%27') });
  ${LIVE}
  try { await send({ ok: true, value: await (async () => { ${body} })() }); }
  catch (e) { await send({ ok: false, error: String((e && e.message) || e) }); }
})();`;
  const file = join(ctx.qa, 'eval.js');
  for (let i = 0; i < 80 && existsSync(file); i++) await sleep(250);
  writeFileSync(file, js);
  for (let i = 0; i < 80 && existsSync(file); i++) await sleep(250);
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    await sleep(500);
    const msg = await ctx.page(`
      let after = 0;
      for (let i = 0; i < 20; i++) {
        const p = await invoke('log_entries', { after, limit: 500 });
        const e = p.entries.find((x) => x.message.startsWith('QA${id}:'));
        if (e) return e.message;
        if (!p.more) return null;
        after = p.rev;
      }
      return null;`);
    if (msg) {
      const r = JSON.parse(decodeURIComponent(msg.slice(msg.indexOf(':') + 1)));
      if (!r.ok) throw new Error(`Live Studio script: ${r.error}`);
      return r.value;
    }
  }
  throw new Error(`no answer from the Live Studio within ${timeoutMs} ms`);
}

export default {
  area: 'livestability',
  covers: { panels: [], mcp: [] },
  shallow: [],
  flows: [
    {
      name: 'a lost GPU context while recording: a new engine continues the recording',
      platforms: MAC,
      needs: 'live',
      steps: [
        {
          name: 'the Live Studio opens with its compositor',
          async run(ctx) {
            await ctx.page(`await invoke('live_open', { cue: null }); return true;`);
            let ready = null;
            for (let i = 0; i < 12 && !ready?.engine; i++) {
              await sleep(2500);
              ready = await live(ctx, `for (let i = 0; i < 40 && !(store && S().engine); i++) await sleep(250); return store ? { engine: !!S().engine } : null;`, { timeoutMs: 20000 }).catch(() => null);
            }
            ctx.check('the Live Studio has a compositor', !!ready?.engine, ready);
          },
        },
        {
          name: 'the engine is made again and the recording goes on (QA1 #3)',
          async run(ctx) {
            const r = await live(
              ctx,
              `const record = await waitFor(() => { const b = document.querySelector('.live-controls-record'); return b && !b.disabled ? b : null; }, 30000, 'record button');
              click(record);
              await waitFor(() => S().phase === 'recording' && S().recording?.step === 'on' && S().engine?.encodingOrigin != null, 20000, 'recording');
              await sleep(3000);
              const old = S().engine;
              const origin = old.encodingOrigin;
              const before = S().stats?.encoded ?? 0;
              old.qaLoseContext();
              const next = await waitFor(() => { const e = S().engine; return e && e !== old && !e.closed && e.encodingOrigin === origin ? e : null; }, 20000, 'a new engine encoding');
              // The new engine's stats count from its own start: two samples apart must grow.
              await sleep(2000);
              const a = S().stats?.encoded ?? 0;
              await sleep(2500);
              const b = S().stats?.encoded ?? 0;
              const during = { phase: S().phase, step: S().recording?.step ?? null, message: S().message, before, a, b, oldClosed: old.closed, sameClock: next.encodingOrigin === origin, rate: next.encodingSampleRate };
              click(document.querySelector('.live-controls-record'));
              await waitFor(() => S().phase === 'off', 20000, 'recording stopped');
              const files = S().recordedFiles.map((f) => ({ format: f.format, durationMs: f.durationMs, bytes: f.bytes }));
              return { during, files, after: { phase: S().phase, message: S().message } };`,
              { timeoutMs: 120000 },
            );
            ctx.check('the old engine was closed by the lost context', r.during.oldClosed === true, r.during);
            ctx.check('the new engine continues the session clock', r.during.sameClock === true, r.during);
            ctx.check('the recording kept running', r.during.phase === 'recording' && r.during.step === 'on', r.during);
            ctx.check('the new engine encodes', r.during.b > r.during.a, r.during);
            ctx.check('the recording stops normally with its files', r.after.phase === 'off' && r.files.length > 0, r);
            // About 3 s before the loss and more than 3 s after it: one file across both engines (or parts adding up).
            const longest = Math.max(0, ...r.files.map((f) => f.durationMs ?? 0));
            const total = r.files.reduce((n, f) => n + (f.durationMs ?? 0), 0);
            ctx.check('the recording covers the time before and after the loss', total >= 5500, { longest, total, files: r.files });
          },
        },
        {
          name: 'the Live Studio closes',
          async run(ctx) {
            await live(ctx, `if (S().phase === 'recording') { click(document.querySelector('.live-controls-record')); await waitFor(() => S().phase === 'off', 20000, 'stopped'); } return true;`, { timeoutMs: 40000 }).catch(() => null);
            await ctx.page(`await invoke('live_close').catch(() => undefined); return true;`).catch(() => null);
            ctx.check('closed', true);
          },
        },
      ],
    },
  ],
};
