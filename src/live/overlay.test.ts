import { describe, expect, it } from 'vitest';
import type { Measure } from '../panels/slides/layout';
import { layoutLowerThird, MAX_TEXT_LINES, SAFE_MARGIN } from './overlay';
import { supportOf, type Environment } from './support';
import { cueRanges, lowerThirdOf, lowerThirdPages } from './verses';

/** Average glyph width of half the font size. */
const measure: Measure = (text, font) => text.length * font.size * 0.5;

const JOHN = {
  reference: 'Joh 3,16',
  edition: 'Lutherbibel 1912',
  text: 'Also hat Gott die Welt geliebt, daß er seinen eingeborenen Sohn gab, auf daß alle, die an ihn glauben, nicht verloren werden, sondern das ewige Leben haben.',
};

describe('lower third layout', () => {
  it('stays inside the title-safe area at the bottom of the frame', () => {
    for (const [w, h] of [
      [1280, 720],
      [1920, 1080],
      [1080, 1920],
    ] as const) {
      const l = layoutLowerThird(JOHN, w, h, measure);
      const m = Math.round(Math.min(w, h) * SAFE_MARGIN);
      expect(l.band.x).toBe(m);
      expect(l.band.x + l.band.w).toBe(w - m);
      expect(l.band.y + l.band.h).toBe(h - m);
      expect(l.band.y).toBeGreaterThan(h / 3);
      for (const line of l.lines) {
        expect(line.y).toBeGreaterThan(l.band.y);
        expect(line.y).toBeLessThanOrEqual(l.band.y + l.band.h);
      }
    }
  });

  it('shows reference, edition and at most three lines of text', () => {
    const l = layoutLowerThird(JOHN, 1920, 1080, measure);
    expect(l.lines[0]).toMatchObject({ text: 'Joh 3,16', color: 'rubric' });
    expect(l.lines[1]).toMatchObject({ text: 'Lutherbibel 1912', color: 'secondary', align: 'right' });
    const text = l.lines.filter((x) => x.color === 'text');
    expect(text.length).toBeGreaterThan(0);
    expect(text.length).toBeLessThanOrEqual(MAX_TEXT_LINES);
    expect(text.map((x) => x.text).join(' ')).toBe(JOHN.text);
  });

  it('shrinks long text and cuts what still does not fit with an ellipsis', () => {
    const short = layoutLowerThird({ ...JOHN, text: 'Gott ist Liebe.' }, 1920, 1080, measure);
    const long = layoutLowerThird(JOHN, 1920, 1080, measure);
    const size = (l: typeof short) => l.lines.find((x) => x.color === 'text')!.font.size;
    expect(size(long)).toBeLessThanOrEqual(size(short));
    const huge = layoutLowerThird({ ...JOHN, text: JOHN.text.repeat(4) }, 1280, 720, measure);
    const lines = huge.lines.filter((x) => x.color === 'text');
    expect(lines).toHaveLength(MAX_TEXT_LINES);
    expect(lines.at(-1)!.text.endsWith('…')).toBe(true);
  });
});

describe('support check', () => {
  const all: Environment = { secureContext: true, getUserMedia: true, videoEncoder: true, audioEncoder: true, h264: true, aac: true, offscreenCanvas: true, webgl2: true, worker: true, audioWorklet: true };
  const mac = { supported: true, reason: null, os: 'macos', version: '26.7.1' };

  it('passes with every feature on a supported system', () => {
    expect(supportOf(mac, all)).toEqual({ ok: true });
  });

  it('names missing features (e.g. no AudioEncoder before Safari 26)', () => {
    expect(supportOf(mac, { ...all, audioEncoder: false, aac: false })).toEqual({ ok: false, reason: 'features', missing: ['audioEncoder', 'aac'] });
  });

  it('greys out old macOS and Linux whatever the webview offers', () => {
    expect(supportOf({ supported: false, reason: 'macosTooOld', os: 'macos', version: '13.6' }, all)).toEqual({ ok: false, reason: 'macosTooOld', version: '13.6' });
    expect(supportOf({ supported: false, reason: 'linux', os: 'linux', version: '' }, all)).toMatchObject({ ok: false, reason: 'linux' });
  });
});

describe('verse pages', () => {
  it('turns cue canon ids into contiguous ranges', () => {
    expect(cueRanges([43_003_017, 43_003_016, 43_003_018, 45_008_028, 43_003_016])).toEqual([
      { book: 43, chapterFrom: 3, verseFrom: 16, chapterTo: 3, verseTo: 18 },
      { book: 45, chapterFrom: 8, verseFrom: 28, chapterTo: 8, verseTo: 28 },
    ]);
    expect(cueRanges([43_003_016, 43_003_018])).toHaveLength(2);
    expect(cueRanges([5])).toEqual([]);
  });

  it('one page per verse; long verses split like slides, all with reference and edition', () => {
    const long = 'Wort '.repeat(120).trim();
    const pages = lowerThirdPages({
      range: { book: 43, chapterFrom: 3, verseFrom: 16, chapterTo: 3, verseTo: 17 },
      lang: 'de',
      version: 'LUT1912',
      edition: 'Lutherbibel 1912',
      protected: false,
      verses: [
        { chapter: 3, verse: 16, canonId: 43_003_016, text: JOHN.text },
        { chapter: 3, verse: 17, canonId: 43_003_017, text: long },
      ],
    });
    expect(pages.length).toBeGreaterThan(2);
    expect(pages[0]!.text).toBe(JOHN.text);
    expect(pages.every((p) => p.edition === 'Lutherbibel 1912' && p.reference.length > 0)).toBe(true);
    expect(pages.slice(1).map((p) => p.text).join(' ')).toBe(long);
    // the session log reads the verse of each page; the engine gets the lower third without it
    expect(pages[0]!.canonIds).toEqual([43_003_016]);
    expect(pages.slice(1).every((p) => p.canonIds.join() === '43003017')).toBe(true);
    expect(lowerThirdOf(pages[0]!)).toEqual({ reference: pages[0]!.reference, text: JOHN.text, edition: 'Lutherbibel 1912' });
  });
});
