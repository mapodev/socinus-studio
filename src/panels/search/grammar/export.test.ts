import { describe, expect, it } from 'vitest';
import { exportBlocks, exportMarkdown, hitMarkdown, hitPlain, type ExportInput } from './export';

const input: ExportInput = {
  title: 'Grammar search: [G2316 dat]',
  query: '[G2316 dat]',
  summary: '2 verses, 2 hits',
  cut: null,
  hits: [
    { ref: 'Lk 1:30', segs: [{ t: 'παρὰ ', h: false }, { t: 'τῷ θεῷ', h: true }] },
    { ref: 'Rom 1:8', segs: [{ t: 'τῷ θεῷ*', h: true }] },
  ],
  attribution: 'STEPBible (CC BY 4.0)',
};

describe('grammar search export', () => {
  it('marks hits in Markdown and plain text', () => {
    expect(hitMarkdown(input.hits[0]!)).toBe('παρὰ **τῷ θεῷ**');
    expect(hitMarkdown(input.hits[1]!)).toBe('**τῷ θεῷ\\***');
    expect(hitPlain(input.hits[0]!)).toBe('παρὰ ‹τῷ θεῷ›');
  });

  it('builds the document with query, list and attribution', () => {
    const md = exportMarkdown(input);
    expect(md.startsWith('# Grammar search: \\[G2316 dat\\]\n')).toBe(true);
    expect(md).toContain('- **Lk 1:30** παρὰ **τῷ θεῷ**');
    expect(md.trimEnd().endsWith('*STEPBible (CC BY 4.0)*')).toBe(true);
    const blocks = exportBlocks({ ...input, cut: 'first 500' });
    expect(blocks.map((b) => b.kind)).toEqual(['paragraph', 'paragraph', 'paragraph', 'bullet', 'bullet', 'paragraph']);
    expect(blocks[3]!.text).toBe('Lk 1:30  παρὰ ‹τῷ θεῷ›');
  });
});
