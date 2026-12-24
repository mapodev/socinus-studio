import { describe, expect, it } from 'vitest';
import { TEMPLATES, builtinTemplate } from './builtins';
import {
  MAX_TEMPLATE_FILE_BYTES,
  TEMPLATE_FORMAT,
  TemplateFileProblem,
  cleanName,
  parseTemplateFile,
  templateFileText,
  templateErrorKey,
  templateParams,
  uniqueName,
  type TemplateFileError,
} from './file';
import { group, normalizeTree, panel, row, templatePanels, type TemplateNode } from './model';

const KNOWN = new Set(['home', 'reader', 'lexicon', 'guide', 'context', 'notes', 'sermon', 'slides', 'search', 'wordstudy', 'library', 'work', 'prompter', 'preachinglog', 'collections']);

function problem(text: string): TemplateFileError | 'none' {
  try {
    parseTemplateFile(text, KNOWN);
    return 'none';
  } catch (e) {
    if (e instanceof TemplateFileProblem) return e.code;
    throw e;
  }
}

const file = (layout: unknown, extra: Record<string, unknown> = {}) => JSON.stringify({ format: TEMPLATE_FORMAT, version: 1, name: 'Mine', layout, ...extra });
const one = (p: unknown) => ({ kind: 'group', panels: [p] });

describe('template files', () => {
  it('export and import every built-in unchanged', () => {
    for (const t of TEMPLATES) {
      const text = templateFileText('Mine', t.tree, KNOWN);
      const back = parseTemplateFile(text, KNOWN);
      expect(back.name).toBe('Mine');
      const strip = (n: TemplateNode): unknown =>
        n.kind === 'group' ? { ...n } : { dir: n.dir, sizes: n.sizes.map((s) => Math.round(s * 1000)), children: n.children.map(strip) };
      expect(strip(back.tree), t.id).toEqual(strip(normalizeTree(t.tree)!));
    }
  });

  it('keeps only the arrangement: documents, searches, places and one-time requests stay behind', () => {
    const tree = row([
      group([panel('notes', { group: 'B', documentId: 42, nav: 1 }), panel('search', { group: 'A', query: 'Trinität' })], 1),
      group([
        panel('reader', {
          group: 'A',
          version: 'KJV',
          mode: 'interlinear',
          split: { tree: { kind: 'split', dir: 'row', children: [{ kind: 'pane', id: 'main' }, { kind: 'pane', id: 'p2' }], sizes: [0.5, 0.5] }, panes: { p2: { source: 'RNT1630', mode: 'read', coupled: false, place: { book: 43, chapter: 3 } } } },
        }),
      ]),
    ]);
    const text = templateFileText('  Römer\u0007 study  ', tree, KNOWN);
    expect(text).not.toMatch(/documentId|query|Trinität|place|"nav"|"mode": "interlinear"/);
    const parsed = JSON.parse(text);
    expect(parsed).toMatchObject({ format: TEMPLATE_FORMAT, version: 1, name: 'Römer study' });
    const back = parseTemplateFile(text, KNOWN);
    expect(templatePanels(back.tree).map((p) => p.params)).toEqual([
      { group: 'B' },
      { group: 'A' },
      { group: 'A', version: 'KJV', split: { tree: { kind: 'split', dir: 'row', children: [{ kind: 'pane', id: 'main' }, { kind: 'pane', id: 'p2' }], sizes: [0.5, 0.5] }, panes: { p2: { source: 'RNT1630', mode: 'read', coupled: false } } } },
    ]);
    expect(back.tree.kind === 'split' && back.tree.children[0]).toMatchObject({ kind: 'group', active: 1 });
  });

  it('refuses what is not a template, or from a newer version', () => {
    expect(problem('not json')).toBe('json');
    expect(problem('[]')).toBe('format');
    expect(problem(JSON.stringify({ format: 'something-else', version: 1, name: 'x', layout: one({ component: 'reader' }) }))).toBe('format');
    expect(problem(file(one({ component: 'reader' }), { version: 2 }))).toBe('version');
    expect(problem(file(one({ component: 'reader' }), { version: 0 }))).toBe('version');
    expect(problem(file(one({ component: 'reader' }), { version: '1' }))).toBe('format');
    expect(problem(file(one({ component: 'reader' }), { name: '   ' }))).toBe('name');
    expect(problem(file(one({ component: 'reader' }), { name: 'x'.repeat(81) }))).toBe('name');
    expect(problem(file(one({ component: 'reader' })))).toBe('none');
  });

  it('refuses unknown keys anywhere: nothing in a file can be more than an arrangement', () => {
    expect(problem(file(one({ component: 'reader' }), { script: 'alert(1)' }))).toBe('format');
    expect(problem(file({ kind: 'group', panels: [{ component: 'reader' }], onload: 'x' }))).toBe('layout');
    expect(problem(file(one({ component: 'reader', html: '<img src=x onerror=alert(1)>' })))).toBe('layout');
    expect(problem(file(one({ component: 'reader', params: { group: 'A', url: 'https://example.org' } })))).toBe('layout');
    expect(problem(file(one({ component: 'notes', params: { documentId: 3 } })))).toBe('layout');
    expect(problem(file(one({ component: 'reader', params: { version: '../../etc/passwd' } })))).toBe('layout');
    expect(problem(file(one({ component: 'reader', params: { group: 'Z' } })))).toBe('layout');
    expect(problem(file({ kind: 'split', dir: 'row', sizes: [1], children: [one({ component: 'reader' })], extra: 1 }))).toBe('layout');
    expect(problem('{"format":"socinus-studio-template","version":1,"name":"x","layout":{"kind":"group","panels":[{"component":"reader"}]},"__proto__":{"polluted":1}}')).toBe('format');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('refuses panels this app does not know, naming them', () => {
    try {
      parseTemplateFile(file(one({ component: 'cryptominer' })), KNOWN);
      throw new Error('accepted');
    } catch (e) {
      expect(e).toBeInstanceOf(TemplateFileProblem);
      expect((e as TemplateFileProblem).code).toBe('panel');
      expect((e as TemplateFileProblem).detail).toBe('cryptominer');
    }
    expect(problem(file(one({ component: '__proto__' })))).toBe('panel');
    expect(problem(file(one({ component: 'constructor' })))).toBe('panel');
  });

  it('checks split views strictly', () => {
    const split = (panes: unknown, tree: unknown = { kind: 'split', dir: 'row', children: [{ kind: 'pane', id: 'main' }, { kind: 'pane', id: 'p2' }], sizes: [0.5, 0.5] }) =>
      file(one({ component: 'reader', params: { split: { tree, panes } } }));
    expect(problem(split({ p2: { source: 'KJV', mode: 'read', coupled: true } }))).toBe('none');
    expect(problem(split({ p2: { source: 'KJV', place: { book: 1, chapter: 1 } } }))).toBe('layout');
    expect(problem(split({ p2: { source: 'KJV', mode: 'html' } }))).toBe('layout');
    expect(problem(split({ p2: { source: 'KJV', coupled: 'yes' } }))).toBe('layout');
    expect(problem(split({ p2: { source: '<script>' } }))).toBe('layout');
    expect(problem(split({ p2: { source: 'KJV' }, p9: { source: 'LUT1912' } }))).toBe('layout');
    expect(problem(split({ p2: { source: 'KJV' } }, { kind: 'pane', id: 'main' }))).toBe('layout');
    expect(problem(split({ x: { source: 'KJV' } }))).toBe('layout');
  });

  it('bounds size, depth and counts', () => {
    expect(problem(file(one({ component: 'reader' }), { name: 'x', pad: ' '.repeat(MAX_TEMPLATE_FILE_BYTES) }))).toBe('size');
    let deep: unknown = one({ component: 'reader' });
    for (let i = 0; i < 8; i += 1) deep = { kind: 'split', dir: i % 2 ? 'row' : 'column', sizes: [1, 1], children: [deep, one({ component: 'lexicon' })] };
    expect(problem(file(deep))).toBe('limits');
    expect(problem(file({ kind: 'group', panels: Array.from({ length: 9 }, () => ({ component: 'reader' })) }))).toBe('limits');
    const wide = { kind: 'split', dir: 'row', sizes: Array(9).fill(1), children: Array.from({ length: 9 }, () => one({ component: 'reader' })) };
    expect(problem(file(wide))).toBe('limits');
    const many = {
      kind: 'split',
      dir: 'row',
      sizes: Array(5).fill(1),
      children: Array.from({ length: 5 }, () => ({ kind: 'split', dir: 'column', sizes: Array(4).fill(1), children: Array.from({ length: 4 }, () => one({ component: 'notes' })) })),
    };
    expect(problem(file(many))).toBe('limits');
    expect(problem(file({ kind: 'split', dir: 'row', sizes: [1, -1], children: [one({ component: 'reader' }), one({ component: 'lexicon' })] }))).toBe('layout');
    expect(problem(file({ kind: 'split', dir: 'diagonal', sizes: [1], children: [one({ component: 'reader' })] }))).toBe('layout');
    expect(problem(file({ kind: 'group', panels: [] }))).toBe('layout');
    expect(problem(file({ kind: 'group', panels: [{ component: 'reader' }], active: 3 }))).toBe('layout');
  });

  it('names the reason of a failed import, from the file check or the open dialog', () => {
    expect(templateErrorKey(new TemplateFileProblem('panel', 'x'))).toBe('templates.error.panel');
    expect(templateErrorKey(new Error('[template-size] the template file is too large'))).toBe('templates.error.size');
    expect(templateErrorKey('[template-io] denied')).toBe('templates.error.io');
    expect(templateErrorKey(new Error('[save-ticket] gone'))).toBeNull();
  });

  it('names: cleaned, numbered when taken', () => {
    expect(cleanName('  a\n b\t ')).toBe('a b');
    expect(cleanName('\u2028')).toBeNull();
    expect(cleanName(3)).toBeNull();
    expect(uniqueName('Study', ['Exegesis'])).toBe('Study');
    expect(uniqueName('Study', ['Study', 'Study (2)'])).toBe('Study (3)');
    const long = 'x'.repeat(80);
    expect([...uniqueName(long, [long])].length).toBeLessThanOrEqual(80);
  });

  it('template parameters: link group, and a reader its edition and split view', () => {
    expect(templateParams('lexicon', { group: 'C', word: 'G26' }, false)).toEqual({ group: 'C' });
    expect(templateParams('reader', { group: null, version: 'ELB1905', passage: 3 }, false)).toEqual({ group: null, version: 'ELB1905' });
    expect(templateParams('reader', { version: 7 }, false)).toBeUndefined();
    const parallel = templatePanels(builtinTemplate('parallel')!.tree)[0]!;
    expect(templateParams('reader', { split: parallel.params!.split }, false)).toMatchObject({
      split: { panes: { p2: { source: 'RNT1630' }, p3: { source: 'KJV' } } },
    });
  });
});

describe('template files: export reads back as an import would', () => {
  it('refuses to export a workspace the import would refuse (too many tabs)', () => {
    const crowded = group(Array.from({ length: 9 }, () => panel('notes')));
    expect(() => templateFileText('Crowded', crowded, KNOWN)).toThrowError(expect.objectContaining({ code: 'limits' }));
  });

  it('never writes a zero size: a sliver of a pane stays importable', () => {
    const tree = row([group([panel('reader')]), group([panel('notes')])], [0.99996, 0.00004]);
    const text = templateFileText('Sliver', tree, KNOWN);
    const sizes = JSON.parse(text).layout.sizes as number[];
    expect(sizes.every((s) => s > 0)).toBe(true);
    expect(() => parseTemplateFile(text, KNOWN)).not.toThrow();
  });

  it('reads a file with a UTF-8 byte order mark', () => {
    const text = `﻿${file(one({ component: 'reader' }))}`;
    expect(problem(text)).toBe('none');
  });
});
