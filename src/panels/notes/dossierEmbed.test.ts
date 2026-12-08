import { describe, expect, it } from 'vitest';
import type { DocJson } from '../../ipc/api';
import type { DossierEmbed } from '../../ipc/dossier';
import { noteDossierRefs, type DossierEmbedLabels } from './dossierEmbed';
import { noteMarkdown, notePdfBlocks } from './noteExport';

const LABELS: DossierEmbedLabels = {
  received: 'Received reading',
  socinian: 'Socinian answer',
  terms: 'Key terms',
  dossier: 'Dossier',
  referenceOnly: 'reference only',
  kinds: { grammar: 'Grammar', context: 'Context', parallel: 'Parallel', text: 'Text' },
};

const DOC: DocJson = {
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Jhn 1:1' }] },
    { type: 'dossierEmbed', attrs: { dossierId: 'joh-1-1', lang: 'en' } },
    { type: 'dossierEmbed', attrs: { dossierId: null, lang: 'en' } },
    { type: 'dossierEmbed', attrs: { dossierId: 'joh-20-28', lang: 'en' } },
  ],
};

const GRANTED: DossierEmbed = {
  id: 'joh-1-1',
  lang: 'en',
  label: 'John 1:1',
  title: 'Was the Word the one God?',
  question: 'Q',
  common: 'Received summary.',
  socinian: { summary: 'Socinian summary.', arguments: [{ kind: 'grammar', text: 'Article argument.' }] },
  terms: [{ testament: 'NT', strong: 3056, lemma: 'λόγος', translit: 'logos', gloss: null, note: 'Why it matters.' }],
  error: null,
};
const OVER_BUDGET: DossierEmbed = { ...GRANTED, id: 'joh-20-28', title: 'My Lord and my God', label: 'John 20:28', common: null, socinian: null, terms: [], error: 'budget' };

describe('dossiers embedded in notes', () => {
  it('lists valid references in document order', () => {
    expect(noteDossierRefs(DOC)).toEqual([
      { id: 'joh-1-1', lang: 'en' },
      { id: 'joh-20-28', lang: 'en' },
    ]);
  });

  it('exports granted text to Markdown and keeps the rest a reference', () => {
    const md = noteMarkdown(DOC, 'Response', [], 'ref', { embeds: [GRANTED, OVER_BUDGET], labels: LABELS });
    expect(md).toContain('#### Socinian answer\n\nSocinian summary.');
    expect(md).toContain('- Grammar: Article argument.');
    expect(md).toContain('- λόγος (logos, G3056) — Why it matters.');
    expect(md).toContain('Received summary.');
    expect(md).toContain('Dossier: My Lord and my God · John 20:28 · socinusstudio://dossier/joh-20-28 (reference only)');
  });

  it('prints nothing of a dossier without granted text', () => {
    const md = noteMarkdown(DOC, 'Response', [], 'ref');
    expect(md).not.toContain('Socinian summary.');
    expect(notePdfBlocks(DOC)).toEqual([{ kind: 'heading', level: 2, text: 'Jhn 1:1' }]);
  });

  it('gives PDF blocks in the same order', () => {
    const blocks = notePdfBlocks(DOC, { embeds: [GRANTED, OVER_BUDGET], labels: LABELS });
    expect(blocks.map((b) => b.kind)).toEqual(['heading', 'heading', 'paragraph', 'heading', 'paragraph', 'bullet', 'heading', 'bullet', 'paragraph', 'paragraph']);
    expect(blocks[blocks.length - 1]!.text).toContain('(reference only)');
  });
});
