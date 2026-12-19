import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { PanelProps } from '../registry';
import { TOPIC_PATHS, matchPaths, stationLocator } from './topics';
import { readingLabel } from '../plans/plans';
import { timingScale } from '../../testing/budget';

/** The panel in a UI language (server rendering reads the settings' initial state, set from the OS language). */
async function renderer(lang: string) {
  vi.resetModules();
  vi.stubGlobal('navigator', { languages: [lang], language: lang });
  const { TopicsPanel } = await import('./TopicsPanel');
  return (params: Record<string, unknown>) =>
    renderToStaticMarkup(createElement(TopicsPanel, { params, api: { updateParameters: () => undefined } } as unknown as PanelProps));
}

describe('topic paths', () => {
  it('holds all six paths of the mobile app', () => {
    expect(TOPIC_PATHS.map((p) => p.id)).toEqual(['trinity', 'preexistence', 'atonement', 'original-sin', 'predestination', 'church']);
    expect(TOPIC_PATHS.reduce((n, p) => n + p.stations.length, 0)).toBe(85);
  });

  it('every path opens with all its stations, passages and reasons', async () => {
    for (const lang of ['de', 'en', 'pl'] as const) {
      const render = await renderer(lang);
      for (const path of TOPIC_PATHS) {
        const html = render({ pathId: path.id });
        expect(html).toContain(path.title[lang].replace(/&/g, '&amp;'));
        expect((html.match(/class="topic-station"/g) ?? []).length).toBe(path.stations.length);
        for (const st of path.stations) {
          expect(html).toContain(`data-station="${st.id}"`);
          for (const r of st.refs) expect(html).toContain(readingLabel(r, lang));
        }
      }
    }
  }, 60_000 * timingScale());

  it('names a work passage per language; Polish falls back to the English edition', () => {
    const st = TOPIC_PATHS.flatMap((p) => p.stations).find((s) => s.work && !s.work.pl)!;
    expect(stationLocator(st, 'pl')).toMatchObject({ lang: 'en', section: st.work!.en.section });
    expect(stationLocator(st, 'de')).toMatchObject({ lang: 'de', slug: st.work!.slug });
    expect(TOPIC_PATHS[0]!.stations.filter((s) => s.work).every((s) => stationLocator(s, 'en') !== null)).toBe(true);
  });

  it('finds paths by title in any language', () => {
    expect(matchPaths('Trinität', 'de').map((p) => p.id)).toEqual(['trinity']);
    expect(matchPaths('trój', 'pl').map((p) => p.id)).toEqual(['trinity']);
    expect(matchPaths('xx', 'de')).toEqual([]);
  });
});
