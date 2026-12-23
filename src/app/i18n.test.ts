/**
 * Completeness check of the UI texts (milestone 0.8): every key the code uses exists in DE, EN and
 * PL, no text is empty, no text is an obviously untranslated copy of the English one, no key is
 * registered twice with different texts, and the `{placeholders}` agree across languages. The menu model (native macOS menu + in-app menu bar)
 * is checked the same way.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { addTexts, dictionaries, PLURAL_FORMS, translate, UI_LANGS } from './i18n';
import { installMenuActions } from './menu/menuActions';
import { MENUS, walk, type Label } from './menu/model';

/** Keys registered again with another text: the module loaded last would win. */
const clashes = vi.hoisted(() => new Set<string>());
vi.mock('./i18n', async (original) => {
  const real = await original<typeof import('./i18n')>();
  const addTexts: typeof real.addTexts = (texts) => {
    for (const l of real.UI_LANGS) {
      for (const [k, v] of Object.entries(texts[l] ?? {})) {
        const before = real.dictionaries()[l][k];
        if (before !== undefined && before !== v) clashes.add(`${l}: ${k} = ${JSON.stringify(before)} / ${JSON.stringify(v)}`);
      }
    }
    real.addTexts(texts);
  };
  return { ...real, addTexts };
});

const SRC = fileURLToPath(new URL('..', import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sources(p);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : [];
  });
}

const FILES = sources(SRC).map((path) => ({ path, rel: relative(SRC, path), text: readFileSync(path, 'utf8') }));

/**
 * Texts that may read the same in English and German/Polish: proper names, codes and words the
 * languages share. Matched against the English text; anything else identical to English counts
 * as untranslated.
 */
const SAME_AS_EN: Record<'de' | 'pl', ReadonlySet<string>> = {
  de: new Set([
    'Banner', 'Code', 'Design', 'Forum', 'Gamma', 'Magenta', 'Radius (px)', 'Passphrase', 'Form', 'Format', 'Illustration', 'Interlinear', 'Layout', 'Layouts', 'Lemma', 'Live', 'Minimal', 'Name', 'Parallel',
    'Parallel (Luther · RNT · KJV)', 'Layout: Parallel', 'Person', 'Standard', 'Station {n}', 'Story', 'Stream', 'Stream {date}', 'System', 'Teleprompter',
    'Testament', 'Text', 'Version', 'Website socinianism.com',
  ]),
  pl: new Set(['Format', 'Forum', 'Gamma', 'Magenta', 'Menu', 'Program', 'System', 'Testament', 'Claude Code (terminal)']),
};
/** Proper names and product names, the same everywhere. */
const NAMES = new Set(['Socinus', 'Socinus Studio', 'Chicago', 'Textus Receptus', 'Textus Receptus (TR)', 'Nestle-Aland (NA)', 'ἐγώ εἰμι', 'LaTeX \\footnote', 'biblatex \\cite', 'Claude Desktop', 'VS Code (.vscode/mcp.json)', 'YouTube', 'YouTube Shorts', 'TikTok', 'macOS']);
/** Keys whose text is deliberately the same in every UI language (each language named in itself). */
const ENDONYMS = /^(action\.lang\.|(menu\.)?lang-)/;

/** A text that needs no translation: no letters, a short word, a code, a reference or a name. */
function neutral(s: string): boolean {
  const letters = s.replace(/\{[^}]*\}/g, '').replace(/[^\p{L}]/gu, '');
  if (letters.length <= 3) return true;
  if (/^[A-Z0-9 .:,+–-]+$/.test(s)) return true; // abbreviations, codes, references
  if (/^(?:https?|rtmps?):\/\//.test(s)) return true; // URLs and URL placeholders
  return NAMES.has(s.trim());
}

function untranslated(key: string, en: string, other: string, lang: 'de' | 'pl'): boolean {
  return other === en && !neutral(en) && !ENDONYMS.test(key) && !SAME_AS_EN[lang].has(en.trim());
}

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)(?:\|[^{}]*)?\}/g)].map((m) => m[1]).sort();

beforeAll(async () => {
  // Every module that registers texts (panels register their own on import).
  for (const f of FILES) if (/\baddTexts\(/.test(f.text) && !f.rel.endsWith('i18n.ts')) await import(/* @vite-ignore */ f.path);
  installMenuActions(); // adds the `menu.<id>` texts from the menu model
});

describe('UI texts DE/EN/PL', () => {
  it('registers a sizeable dictionary', () => {
    expect(Object.keys(dictionaries().en).length).toBeGreaterThan(500);
  });

  it('defines every key in all three languages', () => {
    const d = dictionaries();
    const all = new Set(UI_LANGS.flatMap((l) => Object.keys(d[l])));
    const missing = [...all].flatMap((k) => UI_LANGS.filter((l) => !(k in d[l])).map((l) => `${l}: ${k}`));
    expect(missing).toEqual([]);
  });

  it('registers no key twice with different texts', () => {
    expect([...clashes].sort()).toEqual([]);
  });

  it('has no empty texts', () => {
    const d = dictionaries();
    const empty = UI_LANGS.flatMap((l) => Object.entries(d[l]).filter(([, v]) => v.trim() === '').map(([k]) => `${l}: ${k}`));
    expect(empty).toEqual([]);
  });

  it('has no untranslated English copies in DE or PL', () => {
    const d = dictionaries();
    const copies: string[] = [];
    for (const [k, en] of Object.entries(d.en)) {
      for (const l of ['de', 'pl'] as const) if (untranslated(k, en, d[l][k] ?? '', l)) copies.push(`${l}: ${k} = ${JSON.stringify(en)}`);
    }
    expect(copies).toEqual([]);
  });

  it('uses the same placeholders in every language', () => {
    const d = dictionaries();
    const bad: string[] = [];
    for (const [k, en] of Object.entries(d.en)) {
      const want = placeholders(en).join(',');
      for (const l of ['de', 'pl'] as const) {
        const got = d[l][k];
        if (got != null && placeholders(got).join(',') !== want) bad.push(`${l}: ${k} {${placeholders(got)}} ≠ en {${want}}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('addresses the German reader with "Sie" throughout', () => {
    const familiar = Object.entries(dictionaries().de).filter(([, s]) => /(?<![\p{L}])(du|dir|dich|dein(e[mnrs]?)?)(?![\p{L}])/iu.test(s));
    expect(familiar).toEqual([]);
  });

  it('gives every counted word all forms of its language', () => {
    const d = dictionaries();
    const bad = UI_LANGS.flatMap((l) =>
      Object.entries(d[l]).flatMap(([k, s]) =>
        [...s.matchAll(/\{\w+\|([^{}]*)\}/g)].filter((m) => m[1]!.split('|').length !== PLURAL_FORMS[l].length || m[1]!.split('|').some((f) => f.trim() !== f || f === '')).map((m) => `${l}: ${k} ${m[0]}`),
      ),
    );
    expect(bad).toEqual([]);
  });

  it('defines every key the code uses', () => {
    const d = dictionaries();
    const KEY = String.raw`([a-z][\w-]*(?:\.[\w-]+)+)`;
    const literal = [
      new RegExp(String.raw`\b(?:t|tr)\(\s*(['"])${KEY}\1`, 'g'),
      new RegExp(String.raw`\btranslate\(\s*[^,()]+,\s*(['"])${KEY}\1`, 'g'),
      new RegExp(String.raw`\b\w*Key\s*:\s*(['"])${KEY}\1`, 'g'),
      new RegExp(String.raw`\btitle\(\s*(['"])${KEY}\1`, 'g'),
    ];
    const dynamic = [
      /\b(?:t|tr)\(\s*`([a-z][\w.-]*\.)\$\{/g,
      /\b\w*Key\s*:\s*`([a-z][\w.-]*\.)\$\{/g,
    ];
    const missing = new Set<string>();
    let used = 0;
    for (const f of FILES) {
      for (const re of literal) {
        for (const m of f.text.matchAll(re)) {
          used++;
          const key = m[2]!;
          for (const l of UI_LANGS) if (!(key in d[l])) missing.add(`${l}: ${key} (${f.rel})`);
        }
      }
      for (const re of dynamic) {
        for (const m of f.text.matchAll(re)) {
          const prefix = m[1]!;
          for (const l of UI_LANGS) if (!Object.keys(d[l]).some((k) => k.startsWith(prefix))) missing.add(`${l}: ${prefix}* (${f.rel})`);
        }
      }
    }
    expect(used).toBeGreaterThan(1000);
    expect([...missing].sort()).toEqual([]);
  });
});

describe('counted words in a text', () => {
  addTexts({
    de: { 'test.count': '{n|neuer Vers|neue Verse} in {name}' },
    en: { 'test.count': '{n|new verse|new verses} in {name}' },
    pl: { 'test.count': '{n|nowy werset|nowe wersety|nowych wersetów} w {name}' },
  });
  const say = (lang: 'de' | 'en' | 'pl', n: string | number) => translate(lang, 'test.count', { n, name: 'X' });

  it('takes the form that goes with the number', () => {
    expect([0, 1, 2].map((n) => say('en', n))).toEqual(['0 new verses in X', '1 new verse in X', '2 new verses in X']);
    expect(say('de', 1)).toBe('1 neuer Vers in X');
    expect([1, 2, 5, 12, 22, 25].map((n) => say('pl', n))).toEqual(['1 nowy werset in X', '2 nowe wersety in X', '5 nowych wersetów in X', '12 nowych wersetów in X', '22 nowe wersety in X', '25 nowych wersetów in X'].map((s) => s.replace(' in ', ' w ')));
  });

  it('reads a number that is already written with separators', () => {
    expect(say('en', '1,001')).toBe('1,001 new verses in X');
    expect(say('de', '1')).toBe('1 neuer Vers in X');
    expect(say('pl', '1\u00a0002')).toBe('1\u00a0002 nowe wersety w X');
    expect(say('en', '0.1')).toBe('0.1 new verses in X');
  });
});

describe('menu labels DE/EN/PL (native menu and in-app menu bar)', () => {
  const labels: { id: string; label: Label }[] = [];
  for (const m of MENUS) {
    labels.push({ id: m.id, label: m.label });
    for (const n of walk(m.items)) {
      if (n.kind === 'sep') continue;
      labels.push({ id: n.id, label: n.kind === 'dynamic' ? n.empty : n.label });
    }
  }
  const clean = (s: string) => s.replace('&', '').replace(/\s*…$/, '');

  it('labels every entry in all three languages', () => {
    const empty = labels.flatMap(({ id, label }) => label.flatMap((s, i) => (clean(s).trim() === '' ? [`${UI_LANGS[i]}: ${id}`] : [])));
    expect(empty).toEqual([]);
  });

  it('has no untranslated English labels in DE or PL', () => {
    const copies: string[] = [];
    for (const { id, label } of labels) {
      const en = clean(label[1]);
      ([[0, 'de'], [2, 'pl']] as [number, 'de' | 'pl'][]).forEach(([i, l]) => {
        if (untranslated(id, en, clean(label[i]!), l)) copies.push(`${l}: ${id} = ${JSON.stringify(en)}`);
      });
    }
    expect(copies).toEqual([]);
  });

  it('keeps ellipses consistent across languages', () => {
    const bad = labels.filter(({ label }) => new Set(label.map((s) => s.trimEnd().endsWith('…'))).size > 1).map(({ id }) => id);
    expect(bad).toEqual([]);
  });
});
