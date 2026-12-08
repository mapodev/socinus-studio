import { describe, expect, it } from 'vitest';
import type { DocJson, ExportedQuote } from '../../ipc/api';
import { noteAutoTitle, noteExportAnchors, noteMarkdown, notePdfBlocks } from './noteExport';

const john = { type: 'bible' as const, version: 'LUT1912', canonFrom: 43_003_016, canonTo: 43_003_016 };
const crell = { type: 'work' as const, workSlug: 'crell-ethik', lang: 'de', blockId: 812, charStart: 0, charEnd: 200 };

const DOC: DocJson = {
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Gottes Liebe' }] },
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'Ein ' },
        { type: 'text', text: 'wichtiger', marks: [{ type: 'bold' }] },
        { type: 'text', text: ' Vers:' },
      ],
    },
    { type: 'verseEmbed', attrs: { anchor: john, text: 'Also hat Gott die Welt geliebt …' } },
    {
      type: 'bulletList',
      content: [
        { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Liebe' }] }] },
        {
          type: 'listItem',
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: 'Gabe' }] },
            { type: 'orderedList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Sohn' }] }] }] },
          ],
        },
      ],
    },
    { type: 'blockquote', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Eigenes Zitat' }] }] },
    { type: 'verseEmbed', attrs: { anchor: crell, text: null } },
  ],
};

describe('note document export (B35)', () => {
  it('lists embedded passages in document order', () => {
    expect(noteExportAnchors(DOC)).toEqual([john, crell]);
  });

  it('writes Markdown with granted texts and references for the rest', () => {
    const resolved: ExportedQuote[] = [
      { text: 'Also hat Gott die Welt geliebt, dass er seinen eingeborenen Sohn gab.', citation: 'Joh 3,16 (LUT1912)', protected: false, truncated: false },
      { text: null, citation: 'Crell, Christliche Ethik, II 3', protected: true, truncated: true },
    ];
    expect(noteMarkdown(DOC, 'Liebe', resolved, 'nur als Verweis')).toBe(
      [
        '# Liebe',
        '',
        '## Gottes Liebe',
        '',
        'Ein **wichtiger** Vers:',
        '',
        '> Also hat Gott die Welt geliebt, dass er seinen eingeborenen Sohn gab.',
        '> — Joh 3,16 (LUT1912)',
        '',
        '- Liebe',
        '- Gabe',
        '   1. Sohn',
        '',
        '> Eigenes Zitat',
        '> *Crell, Christliche Ethik, II 3* (nur als Verweis)',
        '',
      ].join('\n'),
    );
  });

  it('never exports stored text of a protected embed the guard did not grant', () => {
    const doc: DocJson = { type: 'doc', content: [{ type: 'verseEmbed', attrs: { anchor: crell, text: 'should never be here' } }] };
    const md = noteMarkdown(doc, 'x', [{ text: null, citation: 'Crell', protected: true, truncated: true }], 'ref');
    expect(md).not.toContain('should never be here');
  });

  it('gives the PDF template blocks with anchors only', () => {
    const blocks = notePdfBlocks(DOC);
    expect(blocks.map((b) => b.kind)).toEqual(['heading', 'paragraph', 'embed', 'bullet', 'bullet', 'ordered', 'quote', 'embed']);
    expect(blocks[5]).toEqual({ kind: 'ordered', level: 2, text: '1. Sohn' });
    expect(blocks[7]).toEqual({ kind: 'embed', level: 0, text: '', anchor: crell });
    expect(JSON.stringify(blocks)).not.toContain('geliebt');
  });

  it('derives an automatic title from heading, first line or passage (L65)', () => {
    const label = () => 'Joh 3,16';
    expect(noteAutoTitle(DOC, label)).toBe('Gottes Liebe');
    const long: DocJson = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Gedanken zur Gnade Gottes in den Briefen des Paulus an die Gemeinde in Rom und anderswo' }] }] };
    expect(noteAutoTitle(long, label)).toBe('Gedanken zur Gnade Gottes in den Briefen des Paulus an die …');
    expect(noteAutoTitle({ type: 'doc', content: [{ type: 'paragraph' }, { type: 'verseEmbed', attrs: { anchor: john } }] }, label)).toBe('Joh 3,16');
    expect(noteAutoTitle({ type: 'doc', content: [{ type: 'paragraph' }] }, label)).toBeNull();
  });
});
