// macOS and Windows build on case-insensitive file systems: two files whose paths differ only in
// letter case are one file there, and so are two modules whose import specifiers do
// (`./presenter` for presenter.ts and Presenter.tsx). The 0.5.0 tag run failed on exactly that
// while Linux passed, so this check runs everywhere.
import { describe, expect, it } from 'vitest';
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(import.meta.dirname, '../..');
const SKIP = new Set(['node_modules', 'target', '.git', 'dist', 'content', 'gen']);
const MODULE_EXT = /\.(d\.ts|tsx|ts|mjs|cjs|jsx|js)$/;

function walk(dir, out) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(relative(ROOT, p).split('\\').join('/'));
  }
  return out;
}

/** Groups of entries whose key matches case-insensitively but which are not identical. */
function clashes(paths, key) {
  const seen = new Map();
  for (const p of paths) {
    const k = key(p).toLowerCase();
    seen.set(k, [...(seen.get(k) ?? []), p]);
  }
  return [...seen.values()].filter((g) => new Set(g.map(key)).size > 1);
}

describe('file names on case-insensitive file systems', () => {
  const files = ['src', 'src-tauri/src', 'scripts', 'docs'].flatMap((d) => walk(join(ROOT, d), []));

  it('has no two paths that differ only in letter case', () => {
    expect(clashes(files, (p) => p)).toEqual([]);
  });

  it('has no two modules whose import specifiers differ only in letter case', () => {
    const modules = files.filter((p) => MODULE_EXT.test(p));
    expect(clashes(modules, (p) => p.replace(MODULE_EXT, ''))).toEqual([]);
  });
});
