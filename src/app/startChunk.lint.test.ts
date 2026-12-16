/**
 * What every window parses before the first chapter is readable: the modules reachable from
 * `main.tsx` through static value imports. Heavy, on-demand code must stay out of that graph:
 * the note editor (Tiptap/ProseMirror), the settings dialog, the lazily registered panels and the
 * slide builder behind the "Present" entries of menus and context menus.
 * One stray value import (a constant, a helper) once pulled each of them back in.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('..', import.meta.url));

/** Static imports that load code (`import type` / all-type specifier lists are erased). */
function valueImports(text: string): string[] {
  const out: string[] = [];
  const re = /^\s*(?:import|export)\s+(type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/gm;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[1]) continue;
    const spec = m[2]!.trim();
    const braces = /^\{([\s\S]*)\}$/.exec(spec);
    if (braces && braces[1]!.split(',').every((s) => !s.trim() || /^type\s/.test(s.trim()))) continue;
    out.push(m[3]!);
  }
  for (const m of text.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)) out.push(m[1]!);
  return out;
}

function resolve(from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const base = join(dirname(from), spec.replace(/\?.*$/, ''));
  for (const p of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')]) {
    if (/\.(tsx?)$/.test(p) && existsSync(p)) return p;
  }
  return null;
}

function startGraph(): { files: Set<string>; packages: Set<string> } {
  const files = new Set<string>();
  const packages = new Set<string>();
  const queue = [join(SRC, 'main.tsx')];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (files.has(file)) continue;
    files.add(file);
    for (const spec of valueImports(readFileSync(file, 'utf8'))) {
      if (!spec.startsWith('.')) {
        packages.add(spec);
        continue;
      }
      const next = resolve(file, spec);
      if (next) queue.push(next);
    }
  }
  return { files, packages };
}

describe('start chunk', () => {
  const { files, packages } = startGraph();
  const rel = new Set([...files].map((f) => relative(SRC, f).replaceAll('\\', '/')));

  it('is found from main.tsx (the walk works)', () => {
    expect(rel.has('app/App.tsx')).toBe(true);
    expect(rel.has('panels/reader/ReaderPanel.tsx')).toBe(true);
  });

  it('does not contain the note editor', () => {
    expect([...packages].filter((p) => p.startsWith('@tiptap') || p.startsWith('prosemirror'))).toEqual([]);
    expect(rel.has('panels/notes/wikiLink.ts')).toBe(false);
  });

  it('does not contain the settings dialog or lazily registered panels', () => {
    for (const f of ['app/SettingsDialog.tsx', 'app/McpSettings.tsx', 'panels/plans/PlansPanel.tsx', 'panels/shortcuts/ShortcutsPanel.tsx']) {
      expect(rel.has(f), f).toBe(false);
    }
  });

  it('does not contain the menu dialogs or the panels opened from menus only', () => {
    for (const f of [
      'panels/notes/BackupDialog.tsx',
      'panels/notes/FullBackup.tsx',
      // the background agent loads it with its first tick
      'panels/notes/fullBackupModel.ts',
      'app/studypack/PackDialog.tsx',
      'app/copyverses/CopyVersesDialog.tsx',
      'panels/collections/CollectionsPanel.tsx',
      'panels/topics/TopicsPanel.tsx',
      // the reader rail and the lexicon use `RailCommentaries` / `DictEntries` instead
      'panels/modules/CommentaryPanel.tsx',
      'panels/modules/DictionaryPanel.tsx',
    ]) {
      expect(rel.has(f), f).toBe(false);
    }
    // their texts stay: titles, menus and the palette need them before a panel is opened
    for (const f of ['panels/collections/texts.ts', 'panels/topics/texts.ts', 'panels/modules/RailCommentaries.tsx', 'panels/modules/DictEntries.tsx']) {
      expect(rel.has(f), f).toBe(true);
    }
  });

  it('does not contain the slide builder, its exporter, the present menu or the sync settings texts', () => {
    for (const f of [
      'panels/slides/store.ts',
      'panels/slides/deck.ts',
      'panels/slides/gather.ts',
      'panels/slides/generators.ts',
      'panels/slides/themes.ts',
      'panels/slides/texts.themes.ts',
      'panels/slides/exporter.ts',
      'panels/slides/render.ts',
      'panels/slides/layout.ts',
      'panels/slides/qr.ts',
      'panels/slides/pdf.ts',
      'panels/slides/presentation.ts',
      'panels/slides/PresentMenu.tsx',
      'app/sync/texts.ts',
      'app/sync/VersionsDialog.tsx',
    ]) {
      expect(rel.has(f), f).toBe(false);
    }
    // the shell reaches them through these; titles, menus and the indicator need the texts at once
    for (const f of ['panels/slides/lazy.ts', 'panels/slides/presentExtras.ts', 'panels/slides/ctxItems.ts', 'panels/slides/texts.ts', 'app/sync/indicatorTexts.ts']) {
      expect(rel.has(f), f).toBe(true);
    }
  });
});
