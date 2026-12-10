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

describe('confirmations', () => {
  it('go through confirmStep, never window.confirm', () => {
    const own = join(SRC, 'app', 'confirm.ts');
    const raw = sources(SRC)
      .filter((f) => f !== own && /\bwindow\.confirm\s*\(/.test(readFileSync(f, 'utf8')))
      .map((f) => relative(SRC, f));
    expect(raw).toEqual([]);
  });
});
