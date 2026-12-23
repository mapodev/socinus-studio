/** Flows that need the Live Studio: skipped only on a runner that lacks parts of it. */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { LIVE_PARTS, liveGate, partsIn } from './live-support.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const source = (path) => readFileSync(join(here, '../../..', path), 'utf8');

describe('flows that need the Live Studio', () => {
  it('knows the parts the app checks', () => {
    const list = /FEATURES: readonly Feature\[\] = \[([^\]]*)\]/.exec(source('src/live/support.ts'))[1];
    expect([...list.matchAll(/'(\w+)'/g)].map((m) => m[1])).toEqual(LIVE_PARTS);
  });

  it('reads the missing parts from the notice of the window, and nothing else', () => {
    expect(partsIn("Live StudioThis system's web engine lacks features live streaming needs: h264, webgl2. Please update macOS/Safari or WebView2.")).toEqual(['h264', 'webgl2']);
    expect(partsIn('something else')).toEqual([]);
  });

  it('runs, skips or fails', () => {
    expect(liveGate({ state: 'ready', missing: [] }, false)).toEqual({ run: true });
    expect(liveGate({ state: 'blocked', missing: ['aac'] }, true)).toMatchObject({ run: false, skip: true, why: 'no Live Studio on this machine: aac' });
    expect(liveGate({ state: 'blocked', missing: ['aac'] }, false)).toMatchObject({ run: false, skip: false });
    // A window that never shows is a fault everywhere, never a skip.
    expect(liveGate({ state: 'none', missing: [] }, true)).toMatchObject({ run: false, skip: false });
  });

  it('every flow that opens the Live Studio to work in it says so', () => {
    for (const f of readdirSync(here).filter((n) => /^(live(cards|filters|session|stability|studio)|onair)\.mjs$/.test(n))) {
      const text = readFileSync(join(here, f), 'utf8');
      const flows = [...text.matchAll(/^ {6}platforms: (MAC|LIVE),$/gm)].length;
      expect(`${f}: ${[...text.matchAll(/^ {6}needs: 'live',$/gm)].length}`).toBe(`${f}: ${flows}`);
    }
  });
});
