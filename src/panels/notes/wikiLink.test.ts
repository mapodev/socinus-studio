// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { findWikiQuery, wikiFromText, WikiLink, WikiSuggest, type WikiQueryState } from './wikiLink';
import { wikiOptions } from './WikiParts';
import { noteMarkdown } from './noteExport';
import type { DocJson } from '../../ipc/api';

describe('findWikiQuery', () => {
  it('finds the open [[ before the cursor', () => {
    expect(findWikiQuery('see [[Trin')).toEqual({ query: 'Trin', start: 4 });
    expect(findWikiQuery('see [[')).toEqual({ query: '', start: 4 });
  });
  it('ignores closed links, line breaks and embeds', () => {
    expect(findWikiQuery('see [[Trinity]] and')).toBeNull();
    expect(findWikiQuery('no link')).toBeNull();
    expect(findWikiQuery('[[a￼b')).toBeNull();
    expect(findWikiQuery(`[[${'x'.repeat(101)}`)).toBeNull();
  });
});

describe('wikiFromText', () => {
  it('turns references into passage links in German and English form', () => {
    expect(wikiFromText('Joh 1,1', 'de')).toMatchObject({ target: 'ref', from: 43_001_001, to: 43_001_001 });
    expect(wikiFromText('John 1:1', 'de')).toMatchObject({ target: 'ref', from: 43_001_001, to: 43_001_001 });
    expect(wikiFromText('Joh 1,1|Prolog', 'de')).toMatchObject({ target: 'ref', label: 'Prolog' });
  });
  it('turns anything else into a title link', () => {
    expect(wikiFromText('Trinität', 'de')).toEqual({ target: 'title', key: 'Trinität', from: 0, to: 0, label: 'Trinität' });
    expect(wikiFromText('Trinität|die Lehre', 'de')).toMatchObject({ key: 'Trinität', label: 'die Lehre' });
    expect(wikiFromText('  ', 'de')).toBeNull();
  });
});

describe('wikiOptions', () => {
  const uid = vi.fn(async (id: number) => `uid-of-${id}-xxxx`);
  it('offers the passage, documents, books and a new note', async () => {
    const opts = wikiOptions('Joh 3,16', 'de', [{ id: 4, kind: 'sermon', title: 'Joh 3,16 Predigt' }], [], uid);
    expect(opts.map((o) => o.kind)).toEqual(['ref', 'sermon']);
    expect(await opts[0]!.attrs()).toMatchObject({ target: 'ref', from: 43_003_016 });
    expect(await opts[1]!.attrs()).toEqual({ target: 'doc', key: 'uid-of-4-xxxx', from: 0, to: 0, label: 'Joh 3,16 Predigt' });

    const t = wikiOptions('gnade', 'de', [], [{ id: 9, code: 'U_b1', title: 'Über die Gnade' }], uid);
    expect(t.map((o) => o.kind)).toEqual(['book', 'new']);
    expect(await t[0]!.attrs()).toEqual({ target: 'book', key: 'U_b1', from: 0, to: 0, label: 'Über die Gnade' });
    expect(await t[1]!.attrs()).toEqual({ target: 'title', key: 'gnade', from: 0, to: 0, label: 'gnade' });
  });
  it('offers no new note when the title exists', () => {
    const opts = wikiOptions('Gnade', 'de', [{ id: 1, kind: 'note', title: 'gnade' }], [], uid);
    expect(opts.map((o) => o.kind)).toEqual(['note']);
  });
});

describe('wikiLink node in the editor', () => {
  let editor: Editor | null = null;
  afterEach(() => editor?.destroy());

  const make = (onChange: (s: WikiQueryState | null) => void = () => undefined) => {
    editor = new Editor({
      element: document.createElement('div'),
      extensions: [StarterKit.configure({ link: false }), WikiLink.configure({ lang: () => 'de' }), WikiSuggest.configure({ onChange, onKey: () => false })],
      content: '<p></p>',
    });
    return editor;
  };

  it('keeps a stable reference, reads as [[label]] and round-trips through HTML', () => {
    const ed = make();
    ed.commands.insertContent([{ type: 'text', text: 'see ' }, { type: 'wikiLink', attrs: { target: 'doc', key: '0123456789abcdef', from: 0, to: 0, label: 'Trinity' } }]);
    const json = ed.getJSON();
    expect(json.content?.[0]?.content?.[1]).toEqual({ type: 'wikiLink', attrs: { target: 'doc', key: '0123456789abcdef', from: 0, to: 0, label: 'Trinity' } });
    expect(ed.getText()).toBe('see [[Trinity]]');
    const html = ed.getHTML();
    expect(html).toContain('data-wiki-target="doc"');
    ed.commands.setContent(html);
    expect((ed.getJSON().content?.[0]?.content?.[1] as { attrs?: unknown } | undefined)?.attrs).toMatchObject({ target: 'doc', key: '0123456789abcdef', label: 'Trinity' });
  });

  it('reports the open [[ query with the range it replaces', () => {
    const states: (WikiQueryState | null)[] = [];
    const ed = make((s) => states.push(s));
    // happy-dom has no real focus; the plugin only reports while the editor has it.
    vi.spyOn(ed.view, 'hasFocus').mockReturnValue(true);
    ed.commands.insertContent('x [[Tri');
    const last = states.at(-1);
    expect(last?.query).toBe('Tri');
    expect(ed.state.doc.textBetween(last!.from, last!.to)).toBe('[[Tri');
    ed.commands.insertContent(' ok]] y');
    expect(states.at(-1)).toBeNull();
  });

  it('turns a typed [[…]] into a link', () => {
    const ed = make();
    // Input rules run on text input; simulate typing the closing bracket.
    ed.commands.insertContent('note [[Joh 1,1]');
    const { view } = ed;
    const pos = view.state.selection.from;
    const handled = view.someProp('handleTextInput', (f) => f(view, pos, pos, ']', () => view.state.tr.insertText(']', pos, pos)));
    expect(handled).toBe(true);
    const link = ed.getJSON().content?.[0]?.content?.find((n) => n.type === 'wikiLink');
    expect((link as { attrs?: unknown } | undefined)?.attrs).toMatchObject({ target: 'ref', from: 43_001_001, to: 43_001_001 });
  });
});

describe('export of wiki links', () => {
  it('writes [[label]] in Markdown', () => {
    const doc: DocJson = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'see ' }, { type: 'wikiLink', attrs: { target: 'title', key: 'Gnade', from: 0, to: 0, label: 'Gnade' } }] }],
    };
    expect(noteMarkdown(doc, 'T', [], 'ref')).toContain('see [[Gnade]]');
  });
});
