/**
 * Book names and references have Polish forms (`DisplayLang`): no UI code may narrow the UI
 * language to German/English before `bookName`, `bookAbbr` or `formatReference`, or Polish users
 * see English or German book labels. (The parser and the works only know DE/EN; narrowing for
 * those stays allowed.)
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { commentaryRange } from '../../panels/modules/rich';
import { bookAbbr } from './books';

const SRC = fileURLToPath(new URL('../..', import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sources(p);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : [];
  });
}

/** `… ? 'de' : 'en'` or `… ? 'en' : 'de'`: a language narrowed to German/English. */
const NARROW = String.raw`\?\s*'(?:de|en)'\s*:\s*'(?:de|en)'`;
const DISPLAY = String.raw`(?:bookName|bookAbbr|formatReference|formatRange)`;

function violations(file: string, text: string): string[] {
  const out: string[] = [];
  const inline = new RegExp(String.raw`${DISPLAY}\([^;\n]*${NARROW}`, 'g');
  for (const m of text.matchAll(inline)) out.push(`${file}: ${m[0]}`);
  // A function named for references ("refLang", "refLangOf") that narrows: its result ends up in
  // slides, layers and labels through types and fields this scan cannot follow. A narrowing for the
  // DE/EN parser tables is marked "parsed back".
  const refFn = new RegExp(
    String.raw`(?:function (\w*[Rr]ef\w*)\([^)]*\)[^{]*\{\s*return|const (\w*[Rr]ef\w*)\s*=\s*\([^)]*\)\s*(?::\s*\w+\s*)?=>)\s*\(?[^;\n]*${NARROW}(?![^\n]*parsed back)`,
    'g',
  );
  for (const m of text.matchAll(refFn)) out.push(`${file}: ${m[1] ?? m[2]} narrows to German/English`);
  // A value the user edits and the DE/EN parser reads back may stay narrowed, marked "parsed back".
  for (const m of text.matchAll(new RegExp(String.raw`const (\w+)(?::\s*\w+)? = [^;\n]*${NARROW}(?![^\n]*parsed back)`, 'g'))) {
    const name = m[1]!;
    const use = new RegExp(String.raw`${DISPLAY}\([^;\n]*,\s*${name}\b`);
    const hit = use.exec(text);
    if (hit) out.push(`${file}: ${name} → ${hit[0]}`);
  }
  return out;
}

describe('Polish book labels', () => {
  it('are never narrowed to German or English in the UI', () => {
    const found = sources(SRC).flatMap((p) => violations(relative(SRC, p), readFileSync(p, 'utf8')));
    expect(found).toEqual([]);
  });

  it('show in commentary ranges', () => {
    expect(commentaryRange(1_000_000, 1_999_999, 'pl', 'księga')).toBe(`${bookAbbr(1, 'pl')} – księga`);
    expect(bookAbbr(1, 'pl')).not.toBe(bookAbbr(1, 'en'));
  });
});
