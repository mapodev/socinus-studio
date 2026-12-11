import { describe, expect, it, vi } from 'vitest';
import { translate } from '../../app/i18n';
import type { Anchor, ExportedQuote, MarkColor } from '../../ipc/api';
import type { HighlightRow, WorkPlace } from '../../ipc/highlights';
import { collectTexts, csvField, csvList, EXPORT_TEXT_MAX, exportContent, exportRecords, QUOTE_BATCH, type QuoteIo } from './exportFormats';
import './texts';
import '../reader/markTexts';

const t = (key: string, vars?: Record<string, string | number>) => translate('de', key, vars);
let next = 1;

function bible(from: number, to = from, color: MarkColor = 'yellow', version: string | null = null): HighlightRow {
  return { id: next++, anchor: { type: 'bible', version, canonFrom: from, canonTo: to }, color, style: 'fill', createdAt: 1_765_000_000, updatedAt: 1_765_000_000, place: null };
}

const catechism: WorkPlace = { workId: 3, title: 'Rakauer Katechismus', author: 'Fausto Sozzini', sectionId: 9, sectionTitle: 'Von der Person Christi' };
function work(): HighlightRow {
  return { id: next++, anchor: { type: 'work', workSlug: 'katechismus', lang: 'de', blockId: 3, charStart: 0, charEnd: 40 }, color: 'blue', style: 'underline', createdAt: 0, updatedAt: 0, place: catechism };
}

/** Fake guard: free anchors resolve, protected ones resolve until the budget is used up. */
function fakeIo(budget: number): QuoteIo & { calls: Anchor[][] } {
  const calls: Anchor[][] = [];
  let left = budget;
  return {
    calls,
    exportQuotes: vi.fn(async (anchors: Anchor[], dv: string): Promise<ExportedQuote[]> => {
      calls.push(anchors);
      const prot = anchors.some((a) => a.type === 'work' || (a.type === 'bible' && (a.version ?? dv) === 'RNT1630'));
      if (prot) {
        if (left <= 0) throw new Error('[export-pause:12] wait');
        left -= 1;
      }
      return anchors.map((a) => ({ text: a.type === 'bible' ? `Vers ${a.canonFrom}` : 'Werktext', citation: prot ? 'Sozzini, Katechismus' : 'LUT1912', protected: prot, truncated: false }));
    }),
  };
}

describe('highlight export records', () => {
  it('splits Bible references into book, chapter and verses, works into work and section', () => {
    const [b, w] = exportRecords([bible(43_003_016, 43_003_017, 'blue', 'KJV'), work()], {}, 'de', t);
    expect(b).toMatchObject({ kind: 'bible', reference: 'Joh 3,16-17 KJV', book: 43, bookName: 'Johannes', chapter: 3, verseFrom: 16, verseTo: 17, edition: 'KJV', colorName: 'Blau', text: null });
    expect(b!.created).toMatch(/^2025-12-06T/);
    expect(w).toMatchObject({ kind: 'work', reference: 'Von der Person Christi', work: 'Fausto Sozzini, Rakauer Katechismus', workSlug: 'katechismus', style: 'underline', book: null });
  });

  it('quotes CSV fields with separators, quotes and line breaks', () => {
    expect(csvField('plain')).toBe('"plain"');
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('er sprach "Licht"')).toBe('"er sprach ""Licht"""');
    expect(csvField('a\nb')).toBe('"a\nb"');
    expect(csvField(null)).toBe('');
    const csv = csvList(exportRecords([bible(45_008_028)], { yellow: 'Verheißungen, Trost' }, 'de', t));
    expect(csv.startsWith('﻿reference,kind,')).toBe(true);
    expect(csv).toContain('"Röm 8,28","bible","Römer",8,28,8,28,,,,"Gelb – Verheißungen, Trost","yellow","fill",');
    expect(csv.trimEnd().split('\r\n')).toHaveLength(2);
  });

  it('writes JSON without text fields unless texts were asked for', () => {
    const rows = [bible(43_003_016)];
    const plain = JSON.parse(exportContent('json', rows, {}, 'de', t)) as { count: number; highlights: Record<string, unknown>[] };
    expect(plain.count).toBe(1);
    expect(plain.highlights[0]).not.toHaveProperty('text');
    const quotes = new Map([[rows[0]!.id, { text: 'Also hat Gott die Welt geliebt', citation: 'LUT1912', protected: false, truncated: false }]]);
    const withText = JSON.parse(exportContent('json', rows, {}, 'de', t, { quotes, withheld: 0 })) as { highlights: Record<string, unknown>[] };
    expect(withText.highlights[0]).toMatchObject({ text: 'Also hat Gott die Welt geliebt', source: 'LUT1912' });
  });

  it('puts granted texts under their Markdown line, protected ones with their source', () => {
    const rows = [bible(43_003_016), work(), bible(45_008_028)];
    const quotes = new Map<number, ExportedQuote>([
      [rows[0]!.id, { text: 'Also hat Gott', citation: 'LUT1912', protected: false, truncated: false }],
      [rows[1]!.id, { text: 'Christus ist …', citation: 'Sozzini, Katechismus', protected: true, truncated: true }],
    ]);
    const md = exportContent('md', rows, {}, 'de', t, { quotes, withheld: 1 });
    const lines = md.split('\n');
    expect(lines[lines.indexOf('- Joh 3,16 — Gelb') + 1]).toBe('  > Also hat Gott');
    const w = lines.indexOf('- Von der Person Christi — Blau (Unterstrichen)');
    expect(lines.slice(w + 1, w + 3)).toEqual(['  > Christus ist …', '  > — Sozzini, Katechismus']);
    expect(lines[lines.indexOf('- Röm 8,28 — Gelb') + 1]).not.toMatch(/^ {2}>/);
  });
});

describe('collecting texts through the export guard', () => {
  it('asks free texts in batches and protected ones in a single guard action, the rest as references', async () => {
    const free = Array.from({ length: QUOTE_BATCH + 5 }, (_, i) => bible(43_001_001 + i));
    const prot = Array.from({ length: QUOTE_BATCH * 2 }, (_, i) => bible(43_002_001 + i, 43_002_001 + i, 'green', 'RNT1630'));
    const io = fakeIo(5);
    const r = await collectTexts([...free, ...prot], 'LUT1912', io);
    expect(io.calls.map((c) => c.length)).toEqual([QUOTE_BATCH, 5, QUOTE_BATCH]);
    const isRnt = (a: Anchor) => a.type === 'bible' && a.version === 'RNT1630';
    expect(io.calls.map((c) => new Set(c.map(isRnt)).size)).toEqual([1, 1, 1]);
    expect(r.quotes.size).toBe(free.length + QUOTE_BATCH);
    expect(r.withheld).toBe(QUOTE_BATCH);
  });

  it('keeps every protected text a reference after a guard pause', async () => {
    const prot = [bible(43_002_001, 43_002_001, 'green', 'RNT1630'), work()];
    const r = await collectTexts([bible(43_001_001), ...prot], 'LUT1912', fakeIo(0));
    expect(r.quotes.size).toBe(1);
    expect(r.withheld).toBe(2);
  });

  it('counts texts the guard held back and stops at the text limit', async () => {
    const io: QuoteIo = { exportQuotes: async (a) => a.map(() => ({ text: null, citation: 'Sozzini', protected: true, truncated: false })) };
    const r = await collectTexts([work(), work()], 'LUT1912', io);
    expect(r.withheld).toBe(2);
    const many = Array.from({ length: EXPORT_TEXT_MAX + 3 }, (_, i) => bible(1_001_001 + (i % 900)));
    const r2 = await collectTexts(many, 'LUT1912', fakeIo(0));
    expect(r2.quotes.size).toBe(EXPORT_TEXT_MAX);
    expect(r2.withheld).toBe(3);
  });

  it('passes other errors on', async () => {
    const io: QuoteIo = { exportQuotes: async () => Promise.reject(new Error('content missing')) };
    await expect(collectTexts([bible(43_003_016)], 'LUT1912', io)).rejects.toThrow('content missing');
  });
});
