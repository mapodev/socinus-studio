/**
 * QA 0.4.0 round 4: no `window.confirm` outside `confirm.ts`. In the app the dialog plugin makes it
 * async, and `if (window.confirm(…))` deleted modules, cleared the history or reset learning
 * progress without asking (a Promise is always truthy). `confirmStep` asks natively instead.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('..', import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/**
 * `window.confirm(`, `globalThis.confirm(`, `self.confirm(` and a bare `confirm(` call (not a method
 * like `api.confirm(` or a declaration like `function confirm(`).
 */
const RAW_CONFIRM = /(?:\b(?:window|globalThis|self)\s*\.\s*confirm|(?<!\.\s*|[\w$]|function\s+)confirm)\s*\(/;

describe('confirmations', () => {
  it('go through confirmStep, never window.confirm', () => {
    const own = join(SRC, 'app', 'confirm.ts');
    const raw = sources(SRC)
      .filter((f) => f !== own && RAW_CONFIRM.test(readFileSync(f, 'utf8')))
      .map((f) => relative(SRC, f));
    expect(raw).toEqual([]);
  });

  it('the pattern catches every global confirm and nothing else', () => {
    for (const bad of ['if (window.confirm(m))', 'globalThis.confirm(m)', 'if (confirm(m)) go();', '!confirm(m)', 'self.confirm(m)', 'return confirm(m);', 'ok = await confirm(m)'])
      expect(RAW_CONFIRM.test(bad), bad).toBe(true);
    for (const ok of ['api.confirmDialog(m)', 'confirmStep(m)', 'store.confirm(m)', 'function confirm(m) {', 'onConfirm(m)', 'reconfirm(m)'])
      expect(RAW_CONFIRM.test(ok), ok).toBe(false);
  });
});
