import { describe, expect, it } from 'vitest';
import type { ContextHit } from '../../ipc/context';
import type { Rebuttal } from '../../ipc/dossier';
import { dossiersStartingAt, termLabel } from '../dossier/terms';
import { rebuttalDoc, rebuttalTitle, type RebuttalLabels } from './doc';

const LABELS: RebuttalLabels = {
  intro: 'Intro',
  received: 'Received reading',
  socinian: 'Socinian answer',
  terms: 'Key terms',
  renderings: 'Renderings',
  works: 'Socinian works',
  dossier: 'Dossier',
  noDossier: 'No dossier',
  kinds: { grammar: 'Grammar', context: 'Context', parallel: 'Parallel', text: 'Text' },
};

const WORK_TEXT = 'A long protected sentence from a work that must never be stored in a note.';

const hit = (blockId: number, inFootnote: boolean): ContextHit => ({
  refId: blockId,
  workId: 7,
  workTitle: 'De Christo',
  workAuthor: 'Sozzini',
  workLang: 'en',
  sectionId: 1,
  sectionTitle: 'Chapter 1',
  blockId,
  inFootnote,
  exact: true,
  editorial: false,
  raw: 'John 1:1',
  excerpt: { text: WORK_TEXT, highlightStart: 0, highlightEnd: 4, cutStart: false, cutEnd: false },
});

const REBUTTAL: Rebuttal = {
  truncated: false,
  budgetExhausted: true,
  dossiersMissing: false,
  paused: false,
  entries: [
    {
      canonFrom: 43001001,
      canonTo: 43001001,
      dossier: {
        id: 'joh-1-1',
        label: 'John 1:1',
        title: 'Was the Word the one God?',
        question: 'The question.',
        common: 'Received summary.',
        socinian: { summary: 'Socinian summary.', arguments: [{ kind: 'grammar', text: 'Article argument.' }] },
        others: [],
      },
      terms: [{ testament: 'NT', strong: 3056, lemma: 'λόγος', translit: 'logos', gloss: { text: 'word', lang: 'en', fallback: false }, note: 'Why it matters.' }],
      renderings: [
        { version: 'KJV', verses: [{ canonId: 43001001, book: 43, chapter: 1, verse: 1, text: 'In the beginning was the Word' }] },
        { version: 'BSB', verses: [{ canonId: 43001001, book: 43, chapter: 1, verse: 1, text: 'In the beginning was the Word,' }] },
      ],
    },
    {
      canonFrom: 43020028,
      canonTo: 43020028,
      // Beyond the budget: link only.
      dossier: { id: 'joh-20-28', label: 'John 20:28', title: 'My Lord and my God', question: 'Q2.', common: null, socinian: null, others: [] },
      terms: [],
      renderings: [],
    },
    { canonFrom: 43003016, canonTo: 43003016, dossier: null, terms: [], renderings: [] },
  ],
};

describe('rebuttal document', () => {
  const works = new Map([
    [
      0,
      {
        hits: [hit(11, false), hit(12, true)],
        anchors: [{ type: 'work' as const, workSlug: 'de-christo', lang: 'en', blockId: 11, charStart: 5, charEnd: 80 }, null],
      },
    ],
  ]);
  const doc = rebuttalDoc(REBUTTAL, works, LABELS, 'en');
  const json = JSON.stringify(doc);

  it('never stores work text, only anchors and citations', () => {
    expect(json).not.toContain(WORK_TEXT);
    const embeds = (doc.content as { type: string; attrs?: { anchor: { type: string }; text: string | null } }[]).filter((n) => n.type === 'verseEmbed');
    const workEmbeds = embeds.filter((n) => n.attrs!.anchor.type === 'work');
    expect(workEmbeds).toHaveLength(1);
    expect(workEmbeds[0]!.attrs!.text).toBeNull();
    expect(json).toContain('Sozzini, De Christo – Chapter 1');
  });

  it('carries the dossier as a reference, and renderings per passage', () => {
    expect(json).toContain('John 1:1 — Was the Word the one God?');
    expect(json).toContain('The question.');
    expect(doc.content).toContainEqual({ type: 'dossierEmbed', attrs: { dossierId: 'joh-1-1', lang: 'en' } });
    expect(json).toContain('BSB: In the beginning was the Word,');
    // The free verse is embedded with its text.
    expect(json).toContain('"version":"KJV"');
  });

  it('never stores dossier text: answer, received reading and key-term notes stay in Rust', () => {
    for (const secret of ['Received summary.', 'Socinian summary.', 'Article argument.', 'Why it matters.']) expect(json).not.toContain(secret);
  });

  it('gives a dossier beyond the budget as link only and marks passages without one', () => {
    expect(json).toContain('Q2.');
    expect(json).not.toContain('Received summary.Q2');
    expect(json).toContain('No dossier');
    expect(rebuttalTitle(REBUTTAL, 'Response', 'en')).toBe('Response: John 1:1, John 20:28, John 3:16');
  });
});

describe('dossier helpers', () => {
  it('labels terms', () => {
    expect(termLabel({ testament: 'OT', strong: 430 })).toBe('H430');
    expect(termLabel({ testament: 'NT', strong: 2316, lemma: 'θεός', translit: 'theos', gloss: { text: 'God' } })).toBe('θεός (theos, G2316) – God');
  });

  it('marks only the first verse of a dossier', () => {
    expect(dossiersStartingAt([43001001])).toEqual(['joh-1-1']);
    expect(dossiersStartingAt([50002006])).toContain('phil-2-6-11');
    expect(dossiersStartingAt([50002007])).toEqual([]);
    expect(dossiersStartingAt([43003016])).toEqual([]);
  });
});
