/**
 * Reference cards (package S7): person, timeline, picture and plan cards keep everything they paint
 * inside the safe area of every slot in 16:9 and 9:16; a person gets the portrait or a monogram
 * with the portrait's credit never cut; a timeline shows 3–7 events around its focus, across in a
 * wide box and down in a tall one; a picture is shown whole with its credit and refuses the take
 * when it cannot be loaded; a plan lists the day's readings.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { CARD_PLACEMENTS, type CardPlacement, type RunItem } from '../../scene/model';
import type { Rect } from '../../scene/transform';
import { fakeCtx } from '../../sources/bibleFakes';
import { cardDefOf, type CardKind, type TakeContext } from '../cards';
import { clearOf } from '../cardPainter';
import { inside, safeRect, zonesFor } from '../safe';
import { slotLayout } from '../slots';
import type { CardDrawEnv } from './draw';

vi.mock('../../../ipc/api', async (original) => ({
  ...(await original<typeof import('../../../ipc/api')>()),
  liveMediaUrl: (id: string) => `livemedia://localhost/${id}`,
}));

/** Portraits are 540×720 (3:4), map snapshots 16:9; a URL with "missing" cannot be loaded. */
beforeAll(() => {
  vi.stubGlobal('fetch', async (url: string) => ({ ok: !String(url).includes('missing'), blob: async () => ({ url: String(url) }) }));
  vi.stubGlobal('createImageBitmap', async (b: { url: string }) => (b.url.startsWith('/history/') ? { width: 540, height: 720, close() {} } : { width: 1600, height: 900, close() {} }));
});

await import('./person');
await import('./timeline');
await import('./picture');
await import('./plan');
const { monogramOf } = await import('./person');
const { horizontal, timelinePage, timelineWindow } = await import('./timeline');
const { PLAN_BAND_READINGS } = await import('./plan');

const FORMATS = [
  { id: 'landscape', base: { w: 1920, h: 1080 } },
  { id: 'portrait', base: { w: 1080, h: 1920 } },
];
const ctx = (): TakeContext => ({
  quote: async () => {
    throw new Error('no quote');
  },
  dossier: async () => {
    throw new Error('no dossier');
  },
  run: { list: [], position: null, aired: new Set() },
  t: (k, vars) => (vars ? [k, ...Object.values(vars)].join(' ') : k),
  uiLang: 'en',
  show: {} as never,
});

const ROLE = 'Italian theologian from Siena, the leading mind of the Minor Reformed Church in Poland, whose Racovian Catechism shaped the movement.';
const EVENTS = [1539, 1562, 1574, 1579, 1580, 1598, 1604, 1605, 1609, 1638, 1658, 1660].map((year, i) => ({ year, label: `Event ${i + 1} in the life of the church at Raków and elsewhere` }));
const entries: Record<string, RunItem[]> = {
  person: [
    { id: 'p1', kind: 'person', name: 'Fausto Sozzini', dates: '1539–1604', role: ROLE, portrait: 'sozzini' },
    { id: 'p2', kind: 'person', name: 'Andrzej Wiszowaty', dates: '1608–1678', role: ROLE, portrait: null },
  ],
  timeline: [
    { id: 't1', kind: 'timeline', title: 'Fausto Sozzini: a life', events: EVENTS.slice(0, 5), focus: 2 },
    { id: 't2', kind: 'timeline', title: 'John 1:1 through the centuries', events: EVENTS, focus: 11 },
  ],
  picture: [{ id: 'm1', kind: 'picture', mediaId: 'a'.repeat(64), caption: 'Jerusalem and Judea', credit: 'Places: OpenBible.info (CC BY 4.0, without OpenStreetMap geometry) · Base map: Natural Earth (public domain) · Socinian places: Socinus Studio, coordinates Wikidata (CC0)' }],
  plan: [
    { id: 'r1', kind: 'plan', plan: 'Gospels in 90 days', day: 12, readings: [[40005000, 40005999]] },
    { id: 'r2', kind: 'plan', plan: 'Bible in a year', day: 200, readings: [[19119000, 19119999], [20001000, 20003999], [43001001, 43001018], [44002000, 44002999], [45008001, 45008039]] },
  ],
};

/** What a page paints in canvas pixels: boxes, texts, all calls. */
function drawIn(kind: CardKind, page: Record<string, unknown>, placement: CardPlacement, format: (typeof FORMATS)[number]) {
  const layout = { ...slotLayout(placement, format), crop: { l: 0, t: 0, r: 0, b: 0 } };
  const slot = { x: layout.x * format.base.w, y: layout.y * format.base.h, w: layout.w * format.base.w, h: layout.h * format.base.h };
  const box = { w: Math.round(slot.w), h: Math.round(slot.h) };
  const env = { box, layout, format: { ...format, output: format.base }, unit: 1 } as never;
  const draw: CardDrawEnv = { box, unit: 1, style: 'ink', placement, clear: clearOf(env, zonesFor(format)) };
  const { ctx: c, calls } = fakeCtx();
  c.letterSpacing = '0px';
  for (const op of ['drawImage', 'clip']) c[op] = (...args: unknown[]) => void calls.push({ op, args, fillStyle: c.fillStyle, strokeStyle: c.strokeStyle, font: c.font });
  const boxes = (cardDefOf(kind)!.draw(c as never, page, draw) ?? []) as Rect[];
  const toCanvas = (b: Rect) => ({ x: slot.x + (b.x * slot.w) / box.w, y: slot.y + (b.y * slot.h) / box.h, w: (b.w * slot.w) / box.w, h: (b.h * slot.h) / box.h });
  const texts = calls.filter((x) => x.op === 'fillText').map((x) => String(x.args[0]));
  return { boxes: boxes.map(toCanvas), texts, calls, slot, box };
}

describe('reference cards in every slot', () => {
  for (const format of FORMATS) {
    for (const placement of CARD_PLACEMENTS) {
      it(`${format.id} ${placement}: everything person, timeline, picture and plan cards paint stays inside the safe area`, async () => {
        const safe = safeRect(format.base, zonesFor(format));
        for (const [kind, list] of Object.entries(entries)) {
          for (const entry of list) {
            const pages = await cardDefOf(kind as CardKind)!.pages(entry as never, ctx());
            expect(pages.length).toBe(1);
            const { boxes } = drawIn(kind as CardKind, pages[0]!, placement, format);
            expect(boxes.length).toBeGreaterThan(0);
            for (const b of boxes) expect(inside(b, safe, 1), `${kind} ${entry.id} ${JSON.stringify(b)} in ${JSON.stringify(safe)}`).toBe(true);
          }
        }
      });
    }
  }
});

describe('person card', () => {
  it('paints the portrait with its credit, or a monogram without one', async () => {
    const def = cardDefOf('person')!;
    const [withPortrait] = await def.pages(entries.person![0] as never, ctx());
    const [without] = await def.pages(entries.person![1] as never, ctx());
    expect(withPortrait).toMatchObject({ portrait: '/history/sozzini.jpg', credit: 'live.content.portraitCredit' });
    expect(without).toMatchObject({ portrait: null, credit: '', monogram: 'AW' });
    const a = drawIn('person', withPortrait!, 'side', FORMATS[0]!);
    expect(a.calls.filter((c) => c.op === 'drawImage')).toHaveLength(1);
    expect(a.texts.join(' ')).toContain('live.content.portraitCredit');
    const b = drawIn('person', without!, 'side', FORMATS[1]!);
    expect(b.calls.some((c) => c.op === 'drawImage')).toBe(false);
    expect(b.texts).toContain('AW');
  });

  it('a portrait that cannot be loaded falls back to the monogram', async () => {
    const [page] = await cardDefOf('person')!.pages({ id: 'x', kind: 'person', name: 'Valentin Smalcius', dates: '', role: '', portrait: 'missing' } as never, ctx());
    expect(page).toMatchObject({ portrait: null, credit: '', monogram: 'VS' });
  });

  it('makes monograms of the first and last name', () => {
    expect(monogramOf('Fausto Sozzini')).toBe('FS');
    expect(monogramOf('Johann Crell')).toBe('JC');
    expect(monogramOf('Szymon Budny')).toBe('SB');
    expect(monogramOf('Erasmus')).toBe('E');
    expect(monogramOf('')).toBe('?');
  });

  it('keeps the whole credit under a long role in a small slot (the role gives way)', async () => {
    const [page] = await cardDefOf('person')!.pages({ ...entries.person![0], role: ROLE.repeat(4) } as never, ctx());
    const { texts } = drawIn('person', page!, 'side', FORMATS[1]!);
    expect(texts.join(' ')).toContain('live.content.portraitCredit');
  });
});

describe('timeline card', () => {
  it('shows at most seven events around the focus, kept inside the list', () => {
    expect(timelineWindow(5, 2)).toEqual([0, 5]);
    expect(timelineWindow(3, 0)).toEqual([0, 3]);
    expect(timelineWindow(12, 0)).toEqual([0, 7]);
    expect(timelineWindow(12, 6)).toEqual([3, 10]);
    expect(timelineWindow(12, 11)).toEqual([5, 12]);
    const page = timelinePage(entries.timeline![1] as never, (y) => `${y} BC`);
    expect(page.events).toHaveLength(7);
    expect(page.events[page.focus]!.year).toBe('1660');
    expect(timelinePage({ id: 'b', kind: 'timeline', title: '', events: [{ year: -586, label: 'Exile' }, { year: 70, label: 'Temple' }], focus: 0 } as never, (y) => `${y} BC`).events[0]!.year).toBe('586 BC');
  });

  it('lies across in 16:9 and down in 9:16, the focus larger and in the rubric colour', async () => {
    const [page] = await cardDefOf('timeline')!.pages(entries.timeline![0] as never, ctx());
    const years = (r: ReturnType<typeof drawIn>) => r.calls.filter((c) => c.op === 'fillText' && /^\d{4}$/.test(String(c.args[0]))).map((c) => ({ x: Number(c.args[1]), y: Number(c.args[2]), colour: c.fillStyle }));
    const across = years(drawIn('timeline', page!, 'full', FORMATS[0]!));
    expect(across).toHaveLength(5);
    expect(new Set(across.map((y) => Math.round(y.y))).size).toBe(1);
    expect(across.every((y, i) => i === 0 || y.x > across[i - 1]!.x)).toBe(true);
    const down = years(drawIn('timeline', page!, 'full', FORMATS[1]!));
    expect(down).toHaveLength(5);
    expect(new Set(down.map((y) => Math.round(y.x))).size).toBe(1);
    expect(down.every((y, i) => i === 0 || y.y > down[i - 1]!.y)).toBe(true);
    expect(down[2]!.colour).not.toBe(down[0]!.colour);
    const dots = drawIn('timeline', page!, 'full', FORMATS[0]!).calls.filter((c) => c.op === 'arc').map((c) => Number(c.args[2]));
    expect(Math.max(...dots)).toBeGreaterThan(Math.min(...dots));
    expect(horizontal(1600, 800)).toBe(true);
    expect(horizontal(800, 1400)).toBe(false);
  });
});

describe('timeline labels', () => {
  it('never run into each other: a long word makes the whole timeline smaller', async () => {
    const words = ['Disputation with Erasmus Johannis', 'Socinus in Transylvania and Poland', 'Printing house and academy at Raków', 'Reply to Volanus', 'Attack in Kraków', 'Death of Faustus Socinus', 'Catechism'];
    const entry = { id: 't3', kind: 'timeline', title: 'A life', events: words.map((label, i) => ({ year: 1578 + i, label })), focus: 3 };
    const [page] = await cardDefOf('timeline')!.pages(entry as never, ctx());
    for (const format of FORMATS) {
      const { boxes } = drawIn('timeline', page!, 'full', format);
      for (const a of boxes) for (const b of boxes) {
        if (a === b) continue;
        const apart = a.x + a.w <= b.x + 0.5 || b.x + b.w <= a.x + 0.5 || a.y + a.h <= b.y + 0.5 || b.y + b.h <= a.y + 0.5;
        expect(apart, `${format.id}: ${JSON.stringify(a)} overlaps ${JSON.stringify(b)}`).toBe(true);
      }
    }
  });
});

describe('words wider than their column (QA2 Live #6)', () => {
  const LONG = 'https://example.org/socinian-places/rakow/printing-house/academy/1602-1638/catalogue';
  const within = (r: ReturnType<typeof drawIn>, safe: Rect) => {
    for (const b of r.boxes) {
      expect(inside(b, r.slot, 1), `${JSON.stringify(b)} in slot ${JSON.stringify(r.slot)}`).toBe(true);
      expect(inside(b, safe, 1), `${JSON.stringify(b)} in safe ${JSON.stringify(safe)}`).toBe(true);
    }
  };

  it('a timeline label that is one long word ends in an ellipsis inside its column, in every format', async () => {
    const words = ['Disputation', LONG, 'Printing house', 'Reply to Volanus', 'Attack in Kraków', 'Death', 'Catechism'];
    const entry = { id: 't4', kind: 'timeline', title: 'A life', events: words.map((label, i) => ({ year: 1578 + i, label })), focus: 1 };
    const [page] = await cardDefOf('timeline')!.pages(entry as never, ctx());
    const cut: string[] = [];
    for (const format of FORMATS) {
      for (const placement of ['full', 'side'] as const) {
        const r = drawIn('timeline', page!, placement, format);
        within(r, safeRect(format.base, zonesFor(format)));
        if (r.texts.some((t) => t.endsWith('…') && LONG.startsWith(t.slice(0, -1)))) cut.push(`${format.id} ${placement}`);
      }
    }
    // Seven columns across 16:9: even the smallest step cannot hold the word.
    expect(cut).toContain('landscape full');
  });

  it("a person's name that is one long word ends in an ellipsis; name and dates never run past the panel", async () => {
    const def = cardDefOf('person')!;
    const [longWord] = await def.pages({ id: 'p3', kind: 'person', name: 'Andrzej-Wiszowaty-Christophorus-Ostorodt-Lubieniecki', dates: '1608–1678', role: ROLE, portrait: 'sozzini' } as never, ctx());
    const [manyWords] = await def.pages({ id: 'p4', kind: 'person', name: ROLE, dates: ROLE, role: ROLE, portrait: 'sozzini' } as never, ctx());
    for (const format of FORMATS) {
      const safe = safeRect(format.base, zonesFor(format));
      for (const placement of ['side', 'full'] as const) {
        const a = drawIn('person', longWord!, placement, format);
        within(a, safe);
        const b = drawIn('person', manyWords!, placement, format);
        within(b, safe);
        // The credit is never cut.
        expect(b.texts.join(' ')).toContain('live.content.portraitCredit');
      }
    }
  });

  it('a slot the operator made very small cuts the role, then the dates, then the name: nothing below the panel', async () => {
    const name = 'Andrzej Wiszowaty the Younger of Philipowo and many other places in the Commonwealth of Poland';
    const [page] = await cardDefOf('person')!.pages({ id: 'p5', kind: 'person', name, dates: '1608–1678, Raków, Kolozsvár, Amsterdam, Leiden, Kraków and elsewhere', role: ROLE, portrait: null } as never, ctx());
    for (const box of [{ w: 120, h: 160 }, { w: 160, h: 120 }, { w: 320, h: 140 }]) {
      const { ctx: c, calls } = fakeCtx();
      c.letterSpacing = '0px';
      const boxes = cardDefOf('person')!.draw(c as never, page!, { box, unit: 1, style: 'ink', placement: 'side', clear: { top: 0, right: 0, bottom: 0, left: 0 } }) as Rect[];
      for (const b of boxes) expect(b.y + b.h, `${JSON.stringify(b)} in ${JSON.stringify(box)}`).toBeLessThanOrEqual(box.h + 0.5);
      expect(calls.some((x) => x.op === 'fillText')).toBe(true);
    }
  });
});

describe('picture card', () => {
  it('shows the picture whole with caption and credit, and refuses a picture that is gone', async () => {
    const def = cardDefOf('picture')!;
    const [page] = await def.pages(entries.picture![0] as never, ctx());
    const r = drawIn('picture', page!, 'full', FORMATS[1]!);
    const img = r.calls.find((c) => c.op === 'drawImage')!;
    const [, , , w, h] = img.args as number[];
    expect(w! / h!).toBeCloseTo(16 / 9, 2);
    expect(r.texts.join(' ')).toContain('Jerusalem');
    expect(r.texts.join(' ')).toContain('Wikidata (CC0)');
    await expect(def.pages({ ...entries.picture![0], mediaId: 'missing' } as never, ctx())).rejects.toThrow('live.content.pictureMissing');
  });
});

describe('plan card', () => {
  it('lists the readings: a lower third for a few, a side panel for more', async () => {
    const def = cardDefOf('plan')!;
    expect(def.placement(entries.plan![0] as never)).toBe('lowerThird');
    expect(def.placement(entries.plan![1] as never)).toBe('side');
    expect(PLAN_BAND_READINGS).toBe(3);
    const [page] = await def.pages(entries.plan![1] as never, ctx());
    expect(page).toMatchObject({ kicker: 'live.content.kind.plan', title: 'live.content.planDay Bible in a year 200' });
    expect((page as { readings: string[] }).readings).toHaveLength(5);
    expect((page as { readings: string[] }).readings[2]).toMatch(/^John 1:1/);
    const { texts } = drawIn('plan', page!, 'side', FORMATS[0]!);
    expect(texts.join(' ')).toContain('John 1:1');
  });
});
