/**
 * QA 0.4.0 round 4: a failed load shows `errorText(e, t)`, never the raw error. Raw strings showed
 * the guard's internal codes ("[read-pause:12] …", English) in German and Polish when the read brake
 * of a protected work or the Racovian NT stopped a chapter, search or word study.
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

describe('error texts', () => {
  it('panels pass load errors through errorText', () => {
    const raw = sources(SRC).filter((f) => /setError\(String\(e/.test(readFileSync(f, 'utf8'))).map((f) => relative(SRC, f));
    expect(raw).toEqual([]);
  });
});
