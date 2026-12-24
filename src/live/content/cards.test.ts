/**
 * Cards of studio content (package S3): every slot keeps its text inside the title-safe area and
 * clear of the vertical-video apps' parts, with short and long content, in 16:9 and 9:16.
 */
import { describe, expect, it } from 'vitest';
import { fakeCtx } from '../sources/bibleFakes';
import { CARD_PLACEMENTS, type CardPlacement, type RunItem } from '../scene/model';
import type { Rect } from '../scene/transform';
import { cardDefOf, type CardKind, type TakeContext } from './cards';
import { clearOf } from './cardPainter';
import type { CardDrawEnv } from './cards/draw';
import './cards/dossier';
import './cards/outline';
import './cards/point';
import { attributionOf, textPages, TEXT_PAGE_CHARS } from './cards/text';
import { inside, safeRect, zonesFor } from './safe';
import { slotLayout } from './slots';

const FORMATS = [
  { id: 'landscape', base: { w: 1920, h: 1080 } },
  { id: 'portrait', base: { w: 1080, h: 1920 } },
];
const LONG = 'Denn also hat Gott die Welt geliebt, dass er seinen eingeborenen Sohn gab, damit alle, die an ihn glauben, nicht verloren werden. '.repeat(6);
const QUOTE = { text: LONG, workTitle: 'De Jesu Christo servatore, pars tertia, caput sextum', author: 'Faustus Socinus', lang: 'la', truncated: false };

const DOSSIER = { id: 'joh-1-1', lang: 'de', label: 'Joh 1,1', title: 'Das Wort im Anfang', question: LONG.slice(0, 280), canonFrom: 43001001, canonTo: 43001001, excerpt: LONG.slice(0, 600), truncated: true };
const ctx = (): TakeContext => ({ quote: async () => QUOTE, dossier: async () => DOSSIER, run: { list: [], position: null, aired: new Set() }, t: (k) => k, uiLang: 'de', show: {} as never });

const entries: Record<string, RunItem[]> = {
  point: [
    { id: 'p1', kind: 'point', number: '1', title: 'Gott ist einer', sub: '' },
    { id: 'p2', kind: 'point', number: 'II.', title: LONG.slice(0, 190), sub: LONG.slice(0, 300) },
  ],
  text: [
    { id: 't1', kind: 'text', title: 'Eine Geschichte', text: 'Kurz.', source: '' },
    { id: 't2', kind: 'text', title: LONG.slice(0, 200), text: LONG, source: 'Eigenes Buch, S. 12' },
  ],
  quote: [{ id: 'q1', kind: 'quote', workId: 1, blockId: 2, start: null, end: null, author: 'Faustus Socinus', work: 'De Jesu Christo servatore' }],
  outline: [
    { id: 'o1', kind: 'outline', title: 'Kurz', points: ['I. Gott'], active: 0 },
    { id: 'o2', kind: 'outline', title: LONG.slice(0, 200), points: Array.from({ length: 12 }, (_, i) => `${i + 1}. ${LONG.slice(0, 120)}`), active: 8 },
    { id: 'o3', kind: 'outline', title: 'Rückblick', points: Array.from({ length: 9 }, (_, i) => `${i + 1}. Punkt`), active: null, group: { docId: 'sermon:1', cueId: 'recap', title: 'Predigt', plannedS: null } },
  ],
  dossier: [{ id: 'd1', kind: 'dossier', dossierId: 'joh-1-1', title: 'Das Wort im Anfang', question: 'Wer ist das Wort?', reference: 'Joh 1,1' }],
};

/** Text boxes of a drawn page in canvas pixels. */
function drawIn(kind: CardKind, page: Record<string, unknown>, placement: CardPlacement, format: (typeof FORMATS)[number]): { boxes: Rect[]; slot: Rect } {
  const layout = { ...slotLayout(placement, format), crop: { l: 0, t: 0, r: 0, b: 0 } };
  const slot = { x: layout.x * format.base.w, y: layout.y * format.base.h, w: layout.w * format.base.w, h: layout.h * format.base.h };
  const box = { w: Math.round(slot.w), h: Math.round(slot.h) };
  const env = { box, layout, format: { ...format, output: format.base }, unit: 1 } as never;
  const draw: CardDrawEnv = { box, unit: 1, style: 'ink', placement, clear: clearOf(env, zonesFor(format)) };
  const { ctx: c } = fakeCtx();
  const boxes = (cardDefOf(kind)!.draw(c as never, page, draw) ?? []) as Rect[];
  return { boxes: boxes.map((b) => ({ x: slot.x + (b.x * slot.w) / box.w, y: slot.y + (b.y * slot.h) / box.h, w: (b.w * slot.w) / box.w, h: (b.h * slot.h) / box.h })), slot };
}

describe('card slots and painters', () => {
  for (const format of FORMATS) {
    for (const placement of CARD_PLACEMENTS) {
      it(`${format.id} ${placement}: the slot and every line of text stay inside the safe area`, async () => {
        const safe = safeRect(format.base, zonesFor(format));
        const { slot: s } = drawIn('point', { kicker: '', main: 'x', foot: '' }, placement, format);
        if (placement !== 'full') expect(inside(s, safe)).toBe(true);
        for (const [kind, list] of Object.entries(entries)) {
          for (const entry of list) {
            const pages = await cardDefOf(kind as CardKind)!.pages(entry as never, ctx());
            expect(pages.length).toBeGreaterThan(0);
            for (const page of pages) {
              const { boxes } = drawIn(kind as CardKind, page, placement, format);
              expect(boxes.length).toBeGreaterThan(0);
              for (const b of boxes) expect(inside(b, safe, 1), `${kind} ${entry.id} ${JSON.stringify(b)} in ${JSON.stringify(safe)}`).toBe(true);
            }
          }
        }
      });
    }
  }
});

describe('point and text cards', () => {
  it('pages a long text at sentences and numbers the pages', () => {
    const pages = textPages('Titel', LONG, 'Quelle');
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.every((p) => p.main.length <= TEXT_PAGE_CHARS)).toBe(true);
    expect(pages[0]!.foot).toBe(`Quelle · 1/${pages.length}`);
    expect(pages.map((p) => p.main).join(' ')).toBe(LONG.trim());
  });

  it('shows a point with its number as the kicker, and a text card without text as a title', async () => {
    expect(await cardDefOf('point')!.pages({ id: 'p', kind: 'point', number: '3', title: 'T', sub: 'S' }, ctx())).toEqual([{ kicker: '3', main: 'T', foot: 'S' }]);
    expect(await cardDefOf('text')!.pages({ id: 't', kind: 'text', title: 'Nur ein Titel', text: '', source: '' }, ctx())).toEqual([{ kicker: '', main: 'Nur ein Titel', foot: '', attribution: false }]);
  });

  it("takes a quote's text and attribution from the guard, never from the entry, and never cuts the attribution", async () => {
    const entry = { id: 'q', kind: 'quote', workId: 1, blockId: 2, start: null, end: null, author: 'label only', work: 'label only' } as const;
    const pages = await cardDefOf('quote')!.pages(entry, ctx());
    expect(pages[0]!.kicker).toBe(attributionOf(QUOTE.author, QUOTE.workTitle));
    expect(cardDefOf('quote')!.protected).toBe(true);
    // Painted in a narrow lower third, every word of "author, work" is still there.
    const { ctx: c, calls } = fakeCtx();
    cardDefOf('quote')!.draw(c as never, pages[0]!, { box: { w: 600, h: 400 }, unit: 1, style: 'paper', placement: 'lowerThird', clear: { top: 0, right: 0, bottom: 0, left: 0 } });
    const painted = calls.filter((x) => x.op === 'fillText').map((x) => String(x.args[0])).join(' ');
    for (const word of attributionOf(QUOTE.author, QUOTE.workTitle).split(' ')) expect(painted).toContain(word);
  });
});
