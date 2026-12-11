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

/** `String(e)` of a caught error. */
const RAW = String.raw`String\((?:e|err|error|reason)\)`;

/**
 * Raw errors handed to something that shows them: a setter (`setError`, `setMessage`, …), a notice
 * or toast, a `message?.(…)` callback, or an `error:`/`text:`/`message:` field (translation vars of
 * a notice, state that is rendered). Review 0.4.0 round 4: `slides.keptUnsavedFailed` showed `String(e)`.
 */
const SHOWN = [
  new RegExp(String.raw`\b(?:set[A-Z]\w*|notice|showNotice|toast\w*|message\??\.?)\(\s*${RAW}`),
  new RegExp(String.raw`\b(?:error|text|message):\s*${RAW}`),
];

/**
 * Kept raw on purpose: module import errors are stored with their `[module:<code>]` code and
 * explained at render time (`ModulesPanel` `explain` / `errorDetail`).
 */
const RAW_ON_PURPOSE = new Set(['panels/modules/importStore.ts']);

describe('error texts', () => {
  it('panels pass load errors through errorText', () => {
    const raw = sources(SRC).filter((f) => /setError\(String\(e/.test(readFileSync(f, 'utf8'))).map((f) => relative(SRC, f));
    expect(raw).toEqual([]);
  });

  it('no raw String(e) reaches an error setter, notice or toast', () => {
    const raw = sources(SRC)
      .filter((f) => !RAW_ON_PURPOSE.has(relative(SRC, f).split('\\').join('/')))
      .flatMap((f) =>
        readFileSync(f, 'utf8')
          .split('\n')
          .flatMap((line, i) => (SHOWN.some((r) => r.test(line)) ? [`${relative(SRC, f)}:${i + 1}`] : [])),
      );
    expect(raw).toEqual([]);
  });

  it('the pattern catches the review finding and leaves checks alone', () => {
    const hit = (line: string) => SHOWN.some((r) => r.test(line));
    expect(hit("showNotice({ text: translate(lang, 'slides.keptUnsavedFailed', { title, error: String(e) }), error: true })")).toBe(true);
    expect(hit('setMessage(String(e));')).toBe(true);
    expect(hit('notice(String(e), true);')).toBe(true);
    expect(hit('message?.(String(e), true);')).toBe(true);
    expect(hit("if (String(e).includes('not found')) return;")).toBe(false);
    expect(hit('const m = /x/.exec(String(e));')).toBe(false);
  });
});
