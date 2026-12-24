// @vitest-environment happy-dom
/**
 * Release check: every bracketed error code the Rust side can emit (`[module:pick] …`, `[read-pause:5] …`,
 * `[backup:no-space]` …) has DE/EN/PL UI text, and the explainer the UI uses never hands the raw
 * `[code]` to the user. The code list is scanned from `src-tauri/src/**` here, so a new code without a
 * translation fails this test. Codes users would still see raw are listed in KNOWN_MISSING (justified);
 * the list can only shrink: a fixed code must be removed from it.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { translate, UI_LANGS, type UiLang } from './i18n';
import { useSettings } from './store';
import { errorText } from './userData';
import { mirrorError } from './mirror/MirrorSettings';
import { useModuleError } from '../panels/modules/moduleError';
import { autoStatusLine, backupErrorKey } from '../panels/notes/fullBackupModel';
import { backendNote } from '../panels/search/backendNote';
import { grammarErrorKey } from '../ipc/grammar';
import { liveErrorText } from '../live/errors';
import { shelfErrorKey } from '../panels/mybooks/model';
import { rntEditionErrorText } from './rntedition/errors';
import { audiobookErrorKey } from '../ipc/audiobooks';
import { templateErrorKey } from './templates/file';
import type { AutoView } from '../ipc/backup';
// Registers the texts of every explainer below (they import them as well; explicit on purpose).
import '../panels/modules/texts';
import '../panels/modules/indexTexts';
import '../panels/notes/backupTexts';
import '../panels/notes/linkTexts';
import '../panels/bookbuilder/texts';
import '../panels/refaudit/texts';
import '../panels/search/grammar/texts';
import '../panels/search/texts';
import '../panels/mybooks/texts';
import '../panels/audiobooks/texts';
import './templates/texts';

// happy-dom has no file: import.meta.url; vitest runs from the repository root.
const SRC = join(process.cwd(), 'src');
const RUST = join(process.cwd(), 'src-tauri', 'src');

// ---------------------------------------------------------------- scan the Rust side

function rustFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return rustFiles(path);
    return name.endsWith('.rs') ? [path] : [];
  });
}

/** Test-only files: `tests.rs`, `tests_*.rs`, `*_tests.rs`. */
const isTestFile = (path: string) => /(^|[\\/])(tests(_[a-z]+)?|[a-z_]+_tests)\.rs$/.test(path);

/** Production part of a Rust file: no `//` comment lines, nothing from the `#[cfg(test)] mod` on. */
function productionSource(path: string): string {
  const lines = readFileSync(path, 'utf8').split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === '#[cfg(test)]' && /^\s*(pub\s+)?mod\s+\w+\s*\{/.test(lines[i + 1] ?? '')) break;
    if (line.trim().startsWith('//')) continue;
    out.push(line);
  }
  return out.join('\n');
}

/**
 * Brackets in Rust strings that are NOT error codes (lower-case names the scan would otherwise take):
 * "[shots]" is the dev-only console prefix of the screenshot harness (`shots.rs`, println!, never shown
 * in the UI); "[the]", "[a]", "[is]", "[art]", "[ist]" are bracketed filler words of the verse-text
 * diff/normalisation helpers (editorial insertions such as "[the] LORD").
 */
const NOT_CODES = new Set(['shots', 'the', 'a', 'is', 'art', 'ist']);

interface Scan {
  /** `family` or `family:sub`, e.g. `module:pick`, `read-pause`, `save-ticket`. */
  codes: Set<string>;
  /** Placeholders the scan could not expand: must stay empty so a new dynamic code is noticed. */
  unresolved: string[];
}

function scanRust(): Scan {
  const files = rustFiles(RUST).filter((f) => !isTestFile(f));
  const codes = new Set<string>();
  const unresolved: string[] = [];
  const moduleCodes = new Set<string>();
  const grammarCodes = new Set<string>();
  let usesModulePlaceholder = false;
  let usesGrammarPlaceholder = false;
  for (const file of files) {
    const src = productionSource(file);
    const rel = relative(RUST, file);
    for (const m of src.matchAll(/ModuleError::new\(\s*"([a-z-]+)"/g)) moduleCodes.add(m[1]!);
    for (const m of src.matchAll(/QueryError\("([A-Za-z]+)"\)/g)) grammarCodes.add(m[1]!);
    for (const m of src.matchAll(/"\[([a-z][a-z-]*)(?::([A-Za-z-]+|\d+|\{[^}]*\}))?\]/g)) {
      const [, family, sub] = m as unknown as [string, string, string | undefined];
      if (NOT_CODES.has(family)) continue;
      if (family.endsWith('-pause')) codes.add(family); // "[read-pause:{}]", "[read-pause:3]": minutes, not a sub-code
      else if (sub === undefined) codes.add(family);
      else if (sub.startsWith('{')) {
        if (family === 'module') usesModulePlaceholder = true;
        else if (family === 'grammar') usesGrammarPlaceholder = true;
        else unresolved.push(`${rel}: [${family}:${sub}]`);
      } else codes.add(`${family}:${sub}`);
    }
  }
  // `#[error("[module:{code}] {detail}")]` of ModuleError: every `ModuleError::new("<code>", …)`.
  if (usesModulePlaceholder) for (const c of moduleCodes) codes.add(`module:${c}`);
  // `format!("[grammar:{}]", e.0)`: the `QueryError("<key>")` values of the grammar engine.
  if (usesGrammarPlaceholder) for (const c of grammarCodes) codes.add(`grammar:${c}`);
  return { codes, unresolved };
}

// ---------------------------------------------------------------- explainers of the UI

const SAMPLE_DETAIL = 'detail text';

/** The message as the UI receives it from a Tauri command (a string / Error with the code in it). */
function sample(code: string): string {
  if (code.endsWith('-pause')) return `[${code}:7] ${SAMPLE_DETAIL}`;
  return code.includes(':') ? `[${code}] ${SAMPLE_DETAIL}` : `[${code}] ${SAMPLE_DETAIL}`;
}

type Explain = (code: string, lang: UiLang) => string | null | undefined;

const tr = (lang: UiLang) => (key: string, vars?: Record<string, string | number>) => translate(lang, key, vars);

/** Auto-backup status line with a failed run: `autoStatusLine` picks the text key. */
function autoFailed(lastError: string): AutoView {
  return {
    enabled: true, folder: '/b', everyDays: 1, onQuit: true, keep: 3, modules: false, hasPassword: false,
    status: { lastAt: null, lastError, failedAt: 5 } as AutoView['status'],
    running: false, folderOk: true, folderFree: null,
  };
}

function moduleExplain(code: string, lang: UiLang): string {
  useSettings.setState({ uiLang: lang });
  const { result } = renderHook(() => useModuleError());
  return result.current(new Error(sample(code)));
}

/**
 * Explainer per code, by what the UI really calls. `undefined` = the UI has no explainer for this code
 * (the raw message is shown); `null` = deliberately silent.
 */
const EXPLAINERS: { match: (code: string) => boolean; explain: Explain }[] = [
  // `errorText` (userData.ts): guard pauses and locks via `parseGuardError`, `[save-ticket]`, `[task]`, `[internal]`, `[file-exists]`.
  {
    match: (c) => ['read-pause', 'export-pause', 'guard-blocked', 'guard-unsaved', 'save-ticket', 'task', 'internal', 'file-exists', 'edition-matter-protected', 'backup-unread-too-large'].includes(c),
    explain: (c, lang) => errorText(new Error(sample(c)), tr(lang)),
  },
  // ModulesPanel `useModuleError`: `modules.err.<code>`.
  { match: (c) => c.startsWith('module:'), explain: moduleExplain },
  // RefAuditPanel (inline in the JSX): format and pick have texts, the rest is shown raw.
  {
    match: (c) => c === 'audit:format' || c === 'audit:pick',
    explain: (c, lang) => translate(lang, c === 'audit:format' ? 'refaudit.unsupported' : 'refaudit.pickAgain'),
  },
  // Full backup: `backupErrorKey` (+ `autoStatusLine` for the quit timeout of the automatic backup).
  {
    match: (c) => c === 'backup:quit-timeout' || c === 'backup:config-damaged',
    explain: (c, lang) => translate(lang, autoStatusLine(autoFailed(sample(c))).key),
  },
  {
    match: (c) => c.startsWith('backup:'),
    explain: (c, lang) => {
      const key = backupErrorKey(sample(c));
      return key === null ? null : key === undefined ? undefined : translate(lang, key);
    },
  },
  // MirrorSettings `mirrorError`.
  { match: (c) => c.startsWith('mirror:'), explain: (c, lang) => mirrorError(sample(c), (k) => translate(lang, k)) },
  // Search: `backendNote` (wildcard errors in the UI language).
  { match: (c) => c.startsWith('search:'), explain: (c, lang) => backendNote(sample(c), tr(lang)) },
  // Grammar search: `grammarErrorKey` → `grammar.err.<key>`.
  {
    match: (c) => c.startsWith('grammar:'),
    explain: (c, lang) => {
      const key = grammarErrorKey(sample(c));
      return key ? translate(lang, `grammar.err.${key}`) : undefined;
    },
  },
  // Live Studio `liveErrorText`: `[live] <category>: <detail>` → `live.err.<category>` (+ detail).
  { match: (c) => c === 'live', explain: (c, lang) => liveErrorText(new Error(sample(c)), tr(lang)) },
  // RNT reading edition dialog `rntEditionErrorText`: `[rnt-edition-…]` → `rntedition.*`.
  { match: (c) => c.startsWith('rnt-edition-'), explain: (c, lang) => rntEditionErrorText(new Error(sample(c)), tr(lang)) },
  // BookBuilderPanel (inline): `[book-exists] <path>` → `book.exists`.
  { match: (c) => c === 'book-exists', explain: (_c, lang) => translate(lang, 'book.exists', { path: '/x/book.pdf' }) },
  // Workspace template import (1.0.0 PT2): `templateErrorKey` → `templates.error.<code>`.
  {
    match: (c) => c.startsWith('template-'),
    explain: (c, lang) => {
      const key = templateErrorKey(new Error(sample(c)));
      return key ? translate(lang, key) : undefined;
    },
  },
  // Audiobook import and library (1.0.0 AB1): `audiobookErrorKey` → `audiobooks.err.<code>`.
  {
    match: (c) => c.startsWith('audiobook:'),
    explain: (c, lang) => {
      const key = audiobookErrorKey(sample(c));
      return key ? translate(lang, key) : undefined;
    },
  },
];

function explainFor(code: string, lang: UiLang): string | null | undefined {
  const e = EXPLAINERS.find((x) => x.match(code));
  return e ? e.explain(code, lang) : undefined;
}

/**
 * Handled without any message: the UI does not show an error for these.
 *  - `backup:cancelled`: the user cancelled; `backupErrorKey` returns null for a quiet end.
 *  - `pack-unapproved`: PackDialog silently re-opens the pack through the file dialog (`packApi.preview(null, p)`).
 */
const QUIET: Record<string, string> = {
  'backup:cancelled': 'user cancelled the backup; nothing to explain',
  'pack-unapproved': 'PackDialog retries through the file picker instead of showing an error',
};

/**
 * Codes the user can see raw today. Every entry is a real finding. The list may only shrink.
 * Each entry says where the raw text reaches the user.
 */
const KNOWN_MISSING: Record<string, string> = {
  'audit:io': 'RefAuditPanel shows the raw error text when a manuscript cannot be read or the report cannot be written',
  'audit:corrupt': 'RefAuditPanel shows the raw error text for a damaged DOCX/ODT/PDF',
  'audit:too-large': 'RefAuditPanel shows the raw error text for a too large manuscript',
  'export-too-large': 'text export (approved.rs) refuses oversized content; callers show errorText() = the raw message',
  'range:empty': 'saving a named range (user/ranges.rs) that names no passage; the raw message reaches the range editor',
  'open:invalid': 'open-data package refused (content/open.rs) on a broken package; the raw message is kept in open_data_error',
};

// ---------------------------------------------------------------- checks

const BRACKET = /\[[a-z][a-z-]*(?::[A-Za-z0-9-]+)?\]/;

/** Why the text for `code` in `lang` is not acceptable (undefined = fine). */
function problem(code: string, lang: UiLang): string | undefined {
  if (code in QUIET) return undefined;
  const text = explainFor(code, lang);
  if (text == null) return `no explainer text in ${lang}`;
  if (!text.trim()) return `empty text in ${lang}`;
  if (BRACKET.test(text)) return `raw bracket code in the ${lang} text: ${text}`;
  if (/^[a-zA-Z]+(\.[a-zA-Z-]+)+$/.test(text)) return `${lang} text is the i18n key itself: ${text}`;
  return undefined;
}

/** DE/EN/PL texts must be three different texts (translate() falls back to German). */
function sameAcrossLanguages(code: string): string | undefined {
  if (code in QUIET) return undefined;
  const [de, en, pl] = UI_LANGS.map((l) => explainFor(code, l));
  if (en === de) return `EN text equals DE text (translation missing, fell back to German): ${en}`;
  if (pl === de) return `PL text equals DE text (translation missing, fell back to German): ${pl}`;
  if (pl === en) return `PL text equals EN text: ${pl}`;
  return undefined;
}

const scan = scanRust();
const codes = [...scan.codes].sort();
const isMissing = (code: string) => UI_LANGS.some((l) => problem(code, l) !== undefined);

afterEach(() => useSettings.setState({ uiLang: 'de' }));

describe('Rust error code scan', () => {
  it('finds the code families the app emits', () => {
    for (const expected of [
      'module:pick', 'module:corrupt', 'module:duplicate', 'module:disabled', 'module:unavailable', 'module:network',
      'read-pause', 'export-pause', 'guard-blocked', 'guard-unsaved', 'save-ticket', 'audit:format', 'backup:no-space',
      'backup:quit-timeout', 'mirror:no-folder', 'search:wildShort', 'search:wildMany', 'grammar:noSlots', 'grammar:badRange',
      'range:empty', 'pack-unapproved', 'file-exists', 'book-exists', 'export-too-large', 'open:invalid',
    ]) {
      expect(codes, `scan misses ${expected}`).toContain(expected);
    }
  });

  it('expands every placeholder code (no unresolved `[family:{…}]`)', () => {
    expect(scan.unresolved).toEqual([]);
  });

  it('leaves out test strings and non-error brackets', () => {
    for (const c of codes) expect(NOT_CODES.has(c)).toBe(false);
    expect(codes).not.toContain('shots');
  });
});

describe('every Rust error code is explained in DE, EN and PL', () => {
  const explained = codes.filter((c) => !(c in KNOWN_MISSING));

  it.each(explained)('%s has text without the raw code', (code) => {
    const problems = UI_LANGS.map((l) => problem(code, l)).filter((p) => p !== undefined);
    expect(problems).toEqual([]);
  });

  it.each(explained.filter((c) => !(c in QUIET)))('%s reads differently in DE, EN and PL', (code) => {
    expect(sameAcrossLanguages(code)).toBeUndefined();
  });
});

describe('KNOWN_MISSING can only shrink', () => {
  it.each(Object.keys(KNOWN_MISSING))('%s is still emitted by Rust and still unexplained in the UI', (code) => {
    expect(codes, `${code} is no longer emitted: remove it from KNOWN_MISSING`).toContain(code);
    expect(isMissing(code), `${code} is explained now: remove it from KNOWN_MISSING`).toBe(true);
  });

  it.each(Object.keys(KNOWN_MISSING))('%s is not handled in any non-test UI source', (code) => {
    const needle = `[${code}]`;
    const hits = tsSources(SRC).filter((f) => readFileSync(f, 'utf8').includes(needle)).map((f) => relative(SRC, f));
    expect(hits, `UI sources now mention ${needle}: add an explainer and remove it from KNOWN_MISSING`).toEqual([]);
  });

  it('only lists scanned codes that are not quiet', () => {
    for (const c of Object.keys(KNOWN_MISSING)) expect(c in QUIET).toBe(false);
  });
});

describe('inline handlers still exist in the UI sources', () => {
  const read = (rel: string) => readFileSync(join(SRC, rel), 'utf8');

  it('RefAuditPanel explains [audit:format] and [audit:pick]', () => {
    const src = read('panels/refaudit/RefAuditPanel.tsx');
    expect(src).toContain("error.includes('[audit:format]') ? t('refaudit.unsupported')");
    expect(src).toContain("error.includes('[audit:pick]') ? t('refaudit.pickAgain')");
  });

  it('BookBuilderPanel explains [book-exists] with book.exists', () => {
    expect(read('panels/bookbuilder/BookBuilderPanel.tsx')).toMatch(/\\\[book-exists\\\][\s\S]{0,200}t\('book\.exists'/);
  });

  it('PackDialog re-asks the file instead of showing [pack-unapproved]', () => {
    expect(read('app/studypack/PackDialog.tsx')).toMatch(/includes\('\[pack-unapproved\]'\)\) return packApi\.preview\(null, p\)/);
  });

  it('shelf explains a duplicate import in all languages', () => {
    const key = shelfErrorKey(new Error('[module:duplicate] x'));
    expect(key).toBe('books.err.duplicate');
    const [de, en, pl] = UI_LANGS.map((l) => translate(l, key!));
    expect(new Set([de, en, pl]).size).toBe(3);
  });
});

function tsSources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return tsSources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}
