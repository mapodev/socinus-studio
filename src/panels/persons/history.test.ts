import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { PanelProps } from '../registry';
import { historyItems } from './palette';
import { curatedTopicItems } from '../topics/palette';
import { MAP, PERSONS, PLACES, TIMELINE, editionFor, lifeEventText, lifeSpan, nameMatch, paragraphs, personById, portraitOf } from './history';
import { timingScale } from '../../testing/budget';

/** The panel in a UI language (server rendering reads the settings' initial state, set from the OS language). */
async function renderer(lang: string) {
  vi.resetModules();
  vi.stubGlobal('navigator', { languages: [lang], language: lang });
  const { PersonsPanel } = await import('./PersonsPanel');
  return (params: Record<string, unknown>) =>
    renderToStaticMarkup(createElement(PersonsPanel, { params, api: { updateParameters: () => undefined } } as unknown as PanelProps));
}
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');

describe('persons & history data', () => {
  it('holds the persons, events and places of the mobile app', () => {
    expect(PERSONS.map((p) => p.id)).toEqual(['sozzini', 'servetus', 'crell', 'enyedi', 'schlichting', 'wiszowaty', 'schmalz', 'voelkel', 'moskorzowski', 'stegmann']);
    expect(TIMELINE.length).toBe(32);
    expect(PLACES.length).toBe(14);
    expect(MAP.seas.length).toBeGreaterThan(0);
    // Every reference resolves.
    for (const p of PERSONS) for (const id of p.places) expect(PLACES.some((pl) => pl.id === id)).toBe(true);
    for (const e of TIMELINE) {
      for (const id of e.persons) expect(personById(id)).toBeDefined();
      for (const id of e.places) expect(PLACES.some((pl) => pl.id === id)).toBe(true);
    }
    for (const pl of PLACES) {
      expect(pl.x).toBeGreaterThanOrEqual(0);
      expect(pl.x).toBeLessThanOrEqual(MAP.width);
      expect(pl.y).toBeGreaterThanOrEqual(0);
      expect(pl.y).toBeLessThanOrEqual(MAP.height);
    }
  });

  it('has licensed portraits for four persons, monograms for the others', () => {
    expect(PERSONS.filter((p) => portraitOf(p.id)).map((p) => p.id)).toEqual(['sozzini', 'servetus', 'crell', 'schlichting']);
    expect(portraitOf('sozzini')).toMatchObject({ header: '/history/sozzini.jpg', objectNumber: 'RP-P-1908-3942' });
  });

  it('formats life dates', () => {
    const s = personById('sozzini')!;
    expect(lifeSpan(s, 'de')).toBe('1539–1604');
    expect(lifeEventText(s.born, 'de')).toBe('5. Dezember 1539, Siena');
    expect(lifeEventText({ year: null }, 'en')).toBeNull();
    expect(lifeSpan({ ...s, born: { year: 1511, approx: true } }, 'en')).toBe('c. 1511–1604');
    // Unknown years read as in the app: death year only, open end, or no dates at all.
    expect(lifeSpan(personById('voelkel')!, 'de')).toBe('† 1618');
    expect(lifeSpan({ ...s, died: { year: null } }, 'en')).toBe('1539–unknown');
    expect(lifeSpan(personById('stegmann')!, 'pl')).toBe('nieznane');
    expect(lifeEventText(personById('stegmann')!.born, 'de')).toBe('Ruppin (Mark Brandenburg)');
    expect(paragraphs('a\n\nb\n \nc')).toEqual(['a', 'b', 'c']);
  });

  it('picks the edition of a work in the UI language first', () => {
    const works = [
      { slug: 'x', lang: 'de', id: 1 },
      { slug: 'x', lang: 'en', id: 2 },
      { slug: 'y', lang: 'de', id: 3 },
    ];
    expect(editionFor(works, 'x', 'pl')?.id).toBe(2);
    expect(editionFor(works, 'x', 'de')?.id).toBe(1);
    expect(editionFor(works, 'y', 'en')?.id).toBe(3);
  });
});

describe('persons panel', () => {
  it('every person page opens with name, dates, biography and events', async () => {
    for (const lang of ['de', 'en', 'pl'] as const) {
      const render = await renderer(lang);
      for (const p of PERSONS) {
        const html = render({ personId: p.id });
        expect(html).toContain(`data-person="${p.id}"`);
        expect(html).toContain(esc(p.name[lang]));
        expect(html).toContain(lifeSpan(p, lang));
        expect(html).toContain(esc(paragraphs(p.bio[lang])[0]!));
        if (portraitOf(p.id)) expect(html).toContain(`src="/history/${p.id}.jpg"`);
        else expect(html).toContain('person-monogram');
      }
    }
  }, 60_000 * timingScale());

  it('lists all persons, the timeline and the map', async () => {
    const render = await renderer('de');
    expect((render({}).match(/data-person=/g) ?? []).length).toBe(PERSONS.length);
    const timeline = render({ view: 'timeline' });
    for (const e of TIMELINE) expect(timeline).toContain(esc(e.title.de));
    const map = render({ view: 'map', placeId: 'rakow' });
    expect((map.match(/class="map-place/g) ?? []).length).toBe(PLACES.length);
    expect(map).toContain('map-place on selected');
    expect(map).toContain(esc(PLACES.find((p) => p.id === 'rakow')!.text.de));
  }, 60_000 * timingScale());
});

describe('one-box results (L13)', () => {
  it('finds persons by any name form and places; topic paths come from their own source', () => {
    expect(nameMatch('socin', ['Fausto Sozzini', 'Faustus Socinus'])).toBe(2);
    expect(nameMatch('lawice', ['Lusławice'])).toBe(1);
    expect(historyItems('Sozzini', 'de')[0]).toMatchObject({ id: 'person-sozzini', label: 'Fausto Sozzini (1539–1604)' });
    expect(historyItems('Socyn', 'pl')[0]?.id).toBe('person-sozzini');
    expect(historyItems('Rakow', 'de').map((i) => i.id)).toContain('place-rakow');
    expect(historyItems('Crell', 'en').map((i) => i.id)).toEqual(['person-crell']);
    expect(curatedTopicItems('Trinity', 'en').map((i) => i.id)).toContain('topic-trinity');
    expect(historyItems('x', 'de')).toEqual([]);
  });
});
