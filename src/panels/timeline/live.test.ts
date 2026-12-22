/** The interpretation timeline on air (package S7): labels only, never excerpts or a father's quote. */
import { describe, expect, it } from 'vitest';
import type { FatherCite, SocinianVoice } from '../../ipc/timeline';
import { cleanRunItem } from '../../live/scene/model';
import { verseTimelineEntry } from './live';

const father = (author: string, year: number): FatherCite =>
  ({ author, authorDates: '', year, work: 'Work', locus: '1', quote: 'SECRET QUOTE', footnote: 'SECRET NOTE', matched: 'quote', workNote: 'SECRET', volume: 1, source: '', dateSource: '' }) as FatherCite;
const voice = (author: string, workTitle: string, year: number | null, slug = 'x'): SocinianVoice =>
  ({ author, year, workId: 1, slug, workTitle, workLang: 'la', sectionTitle: '', blockId: 1, inFootnote: false, excerpt: { text: 'SECRET EXCERPT' }, passages: 1 }) as unknown as SocinianVoice;

describe('verse timeline entries', () => {
  it('merges fathers and Socinian voices by year, focuses the first Socinian voice and carries no protected text', () => {
    const e = verseTimelineEntry(
      { canonId: 43001001, fathers: [father('Origen', 230), father('Augustine', 416), father('Origen', 240)], voices: [voice('Faustus Socinus', 'Explicatio', 1562), voice('Johann Crell', 'De uno Deo', 1631)] },
      'en',
    )!;
    expect(e.title).toBe('John 1:1 through the centuries');
    expect(e.events).toEqual([
      { year: 230, label: 'Origen' },
      { year: 416, label: 'Augustine' },
      { year: 1562, label: 'Faustus Socinus, Explicatio' },
      { year: 1631, label: 'Johann Crell, De uno Deo' },
    ]);
    expect(e.focus).toBe(2);
    expect(JSON.stringify(e)).not.toContain('SECRET');
    expect(cleanRunItem(e)).toEqual(e);
  });

  it('keeps 12 events around the focus and offers nothing below two', () => {
    const many = Array.from({ length: 20 }, (_, i) => father(`Father ${i}`, 100 + i * 10));
    const e = verseTimelineEntry({ canonId: 43001001, fathers: many, voices: [voice('Faustus Socinus', 'Explicatio', 1562)] }, 'de')!;
    expect(e.events).toHaveLength(12);
    expect(e.events[e.focus]!.label).toBe('Faustus Socinus, Explicatio');
    expect(verseTimelineEntry({ canonId: 43001001, fathers: [father('Origen', 230)], voices: [voice('Anon', 'Undated', null, 'none')] }, 'en')).toBeNull();
  });
});
