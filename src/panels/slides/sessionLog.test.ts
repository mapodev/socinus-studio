// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { PreachingInput } from '../../ipc/api';
import { useSettings } from '../../app/store';
import { newDeck, type Slide } from './deck';
import { PresentationLog, slideMark } from './sessionLog';
import '../preachinglog/texts';

const JOHN_3_16 = 43_003_016;
const source = (canonIds: number[]) => ({ version: 'LUT1912', canonIds, book: 43, chapter: 3, verse: 16 });

const verse: Slide = {
  id: 'v',
  kind: 'verse',
  notes: '',
  text: 'Also hat Gott die Welt geliebt',
  reference: 'Joh 3,16',
  edition: 'Lutherbibel 1912',
  verseLabel: '16',
  source: source([JOHN_3_16]),
  part: null,
  protected: false,
};
const quote: Slide = { id: 'q', kind: 'quote', notes: '', text: 'GESCHÜTZTER WERKTEXT', author: 'Faustus Socinus', work: 'De Jesu Christo servatore', quote: { workId: 1, blockId: 2, start: null, end: null } };
const title: Slide = { id: 't', kind: 'title', notes: '', title: 'Gottes Liebe', subtitle: 'Predigt' };
const blank: Slide = { id: 'b', kind: 'blank', notes: '' };

describe('slideMark', () => {
  it('marks verse and comparison slides by their passage', () => {
    expect(slideMark(verse)).toEqual({ range: [JOHN_3_16, JOHN_3_16] });
    const compare: Slide = { id: 'c', kind: 'compare', notes: '', reference: 'Joh 3,16–17', columns: [{ version: 'KJV', edition: 'KJV', text: '', protected: false, source: source([JOHN_3_16, JOHN_3_16 + 1]) }] };
    expect(slideMark(compare)).toEqual({ range: [JOHN_3_16, JOHN_3_16 + 1] });
  });

  it('logs a work quote by its reference, never its text', () => {
    const m = slideMark(quote);
    expect(m).toEqual({ label: 'Faustus Socinus, De Jesu Christo servatore' });
    expect(JSON.stringify(m)).not.toContain('WERKTEXT');
  });

  it('marks other slides by their title; blank slides not at all', () => {
    expect(slideMark(title)).toEqual({ label: 'Gottes Liebe' });
    expect(slideMark({ id: 's', kind: 'section', notes: '', number: '2', title: 'Die Antwort', subtitle: 'x' })).toEqual({ label: '2 Die Antwort' });
    expect(slideMark({ id: 'o', kind: 'outline', notes: '', title: 'Gliederung', items: ['Erstens', 'Zweitens'], active: 1 })).toEqual({ label: 'Zweitens' });
    expect(slideMark({ id: 'o', kind: 'outline', notes: '', title: 'Gliederung', items: ['Erstens'], active: null })).toEqual({ label: 'Gliederung' });
    expect(slideMark({ id: 'w', kind: 'word', notes: '', lemma: 'ἀγάπη', hebrew: false, translit: 'agapē', strong: 'G26', gloss: '', meaning: '', reference: '' })).toEqual({ label: 'ἀγάπη (G26)' });
    expect(slideMark({ id: 'e', kind: 'closing', notes: '', title: 'Amen', subtitle: '', url: '' })).toEqual({ label: 'Amen' });
    expect(slideMark(blank)).toBeNull();
    expect(slideMark(undefined)).toBeNull();
  });
});

describe('PresentationLog', () => {
  type S = Parameters<PresentationLog['update']>[0];
  const deck = newDeck('Weihnachtspredigt', [title, verse, blank, quote], 0);
  const base: S = { presenting: false, current: 0, blackout: false, mode: 'edit', deck, liveSlides: [] };

  function run(steps: [number, Partial<S>][]): PreachingInput[] {
    let now = 0;
    const saved: PreachingInput[] = [];
    const log = new PresentationLog(() => now, (i) => saved.push(i));
    let prev = base;
    for (const [at, patch] of steps) {
      now = at;
      const next = { ...prev, ...patch };
      log.update(next, prev);
      prev = next;
    }
    return saved;
  }

  it('records every slide shown with its time and saves the session when it ends', () => {
    const saved = run([
      [1_000, { presenting: true, mode: 'present' }],
      [31_000, { current: 1 }],
      [61_000, { current: 2 }], // blank: no mark
      [91_000, { current: 3 }],
      [92_000, { blackout: true }], // black screen: nothing new
      [121_000, { presenting: false, mode: 'edit' }],
    ]);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ heldAt: 1_000, durationS: 120, kind: 'presentation', title: 'Weihnachtspredigt' });
    expect(saved[0]!.marks).toEqual([
      { offsetS: 0, range: null, label: 'Gottes Liebe' },
      { offsetS: 30, range: [JOHN_3_16, JOHN_3_16], label: '' },
      { offsetS: 90, range: null, label: 'Faustus Socinus, De Jesu Christo servatore' },
    ]);
  });

  it('does not log a presentation that only flashed up', () => {
    expect(run([[0, { presenting: true }], [5_000, { presenting: false }]])).toEqual([]);
  });

  it('names a live-mode session by its date', () => {
    useSettings.setState({ uiLang: 'en' });
    const saved = run([
      [new Date(2026, 11, 16).getTime(), { presenting: true, mode: 'live', liveSlides: [verse] }],
      [new Date(2026, 11, 16).getTime() + 60_000, { presenting: false }],
    ]);
    expect(saved[0]!.title).toBe('Presentation 16/12/2026');
  });
});
