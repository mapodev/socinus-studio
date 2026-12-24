/**
 * Feature sources of the one box (PLAN-1.0.0 §4.3 no. 2): works by title in any language,
 * sections by heading after "work:", dossiers by question, topic paths, reading plans ("start
 * plan …"); and the lazy registration that keeps their data out of the start chunk.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({
  toc: 0,
  start: [] as [string, number][],
  resume: [] as string[],
  open: [] as [string, Record<string, unknown>][],
  /** Progress the mocked `userApi.plans` returns; `null`: the request fails. */
  progress: null as { planId: string; startDay: number; active: boolean; completed: number[] }[] | null,
}));

vi.mock('../../ipc/api', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../ipc/api')>();
  const works = [
    { id: 1, slug: 'ueber-die-kirche', lang: 'de', title: 'Über die Kirche', author: 'Fausto Sozzini', yearOrig: 1614, edition: null, status: 'ok' },
    { id: 2, slug: 'ueber-die-kirche', lang: 'pl', title: 'O Kościele', author: 'Fausto Sozzini', yearOrig: 1614, edition: null, status: 'ok' },
    { id: 3, slug: 'ueber-die-kirche', lang: 'en', title: 'On the Church', author: 'Fausto Sozzini', yearOrig: 1614, edition: null, status: 'ok' },
    { id: 4, slug: 'ethica-christiana', lang: 'de', title: 'Christliche Ethik', author: 'Johann Crell', yearOrig: 1650, edition: null, status: 'ok' },
  ];
  const sections: Record<number, { id: number; parentId: null; ordinal: number; level: number; title: string }[]> = {
    1: [
      { id: 11, parentId: null, ordinal: 1, level: 1, title: 'Von den Kennzeichen der Kirche' },
      { id: 12, parentId: null, ordinal: 2, level: 1, title: 'Vom Amt der Diener' },
    ],
    4: [{ id: 41, parentId: null, ordinal: 1, level: 1, title: 'Von der Feindesliebe' }],
  };
  return {
    ...real,
    inTauri: () => true,
    api: {
      ...real.api,
      listWorks: async () => works,
      getWorkToc: async (id: number) => {
        calls.toc += 1;
        return { work: works.find((w) => w.id === id)!, sections: sections[id] ?? [] };
      },
    },
    userApi: {
      ...real.userApi,
      plans: async () => {
        if (!calls.progress) throw new Error('offline');
        return calls.progress;
      },
      planSetActive: async (id: string, active: boolean) => {
        calls.resume.push(id);
        return { planId: id, startDay: 1, active, completed: [] };
      },
      planStart: async (id: string, day: number) => {
        calls.start.push([id, day]);
        return { planId: id, startDay: day, active: true, completed: [] };
      },
    },
  };
});
vi.mock('../../ipc/plans', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../ipc/plans')>()), plansApi: { customList: async () => [], appList: async () => [] } }));
vi.mock('../../ipc/topicpaths', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../ipc/topicpaths')>()),
  topicPathsApi: { list: async () => [{ id: 7, title: 'Mein Weg zur Einheit Gottes', intro: '', origin: '', stationCount: 3, updatedAt: 1 }] },
}));
vi.mock('../workspaceApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../workspaceApi')>()),
  openPanel: (kind: string, params: Record<string, unknown>) => void calls.open.push([kind, params]),
  openWork: (workId: number) => void calls.open.push(['work', { workId }]),
  openDossier: (id: string) => void calls.open.push(['dossier', { id }]),
}));

import { useSettings } from '../store';
import { lazySource } from './featureSources';
import { matchSections, matchWorks, sectionQuery, workItems, workScore } from '../../panels/library/palette';
import { dossierItems } from '../../panels/dossier/palette';
import { curatedTopicItems, topicItems } from '../../panels/topics/palette';
import { matchPlans, planItems, startQuery } from '../../panels/plans/palette';
import { PLANS } from '../../panels/plans/plans';
import type { WorkInfo } from '../../ipc/api';

beforeEach(() => {
  useSettings.setState({ uiLang: 'de' });
  calls.open.length = 0;
  calls.start.length = 0;
  calls.resume.length = 0;
  calls.progress = [{ planId: 'gospels-30', startDay: 1, active: true, completed: [] }];
});

const work = (id: number, title: string, lang: string, slug = 'x', author: string | null = null) => ({ id, slug, lang, title, author, yearOrig: null, edition: null, status: 'ok' }) as WorkInfo;

/** Moves the clock past the plans source's 5-second cache (which a slow machine may have filled just now, on the real clock). */
let clock = 0;
function skipPlanCache() {
  clock = Math.max(clock, Date.now()) + 6_000;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(clock);
}
afterEach(() => vi.useRealTimers());

describe('works', () => {
  it('scores title over author over slug, and matches across diacritics', () => {
    const w = work(1, 'Über die Kirche', 'de', 'ueber-die-kirche', 'Fausto Sozzini');
    expect(workScore(w, 'Über die Kirche')).toBe(980);
    expect(workScore(w, 'uber die')).toBe(920);
    expect(workScore(w, 'Kirche')).toBe(860);
    // The slug, then the original title (the catalogue carries only the translations' titles).
    expect(workScore(w, 'ueber die kirche')).toBe(840);
    expect(workScore(w, 'ueber die')).toBe(840);
    expect(workScore(w, 'De Ecclesia')).toBe(820);
    expect(workScore(w, 'Tractatus de Ecclesia')).toBe(820);
    expect(workScore(w, 'sozzini kirche')).toBe(680);
    expect(workScore(w, 'Trinität')).toBeNull();
    expect(workScore(w, 'K')).toBeNull();
  });

  it('puts the UI language edition first among equal hits', () => {
    const list = [work(2, 'O Kościele', 'pl', 'ueber-die-kirche'), work(1, 'Über die Kirche', 'de', 'ueber-die-kirche'), work(3, 'On the Church', 'en', 'ueber-die-kirche')];
    expect(matchWorks(list, 'de ecclesia', 'en')[0]?.work.id).toBe(3);
    expect(matchWorks(list, 'de ecclesia', 'de')[0]?.work.id).toBe(1);
    expect(matchWorks(list, 'o kosciele', 'de').map((h) => h.work.id)).toEqual([2]);
  });

  it('finds a work by its title in each of its languages and opens it', async () => {
    for (const [q, id] of [['Über die Kirche', 1], ['O Kościele', 2], ['On the Church', 3]] as const) {
      const items = await workItems(q);
      expect(items[0]?.id, q).toBe(`work-${id}`);
    }
    const [first] = await workItems('De Ecclesia');
    expect(first?.label).toBe('Über die Kirche – Fausto Sozzini');
    expect(first?.hint).toBe('Werk · DE');
    first!.run();
    expect(calls.open).toEqual([['work', { workId: 1 }]]);
  });

  it('reads the section prefix in every language', () => {
    expect(sectionQuery('work: Kennzeichen')).toBe('Kennzeichen');
    expect(sectionQuery('Werk Kennzeichen')).toBe('Kennzeichen');
    expect(sectionQuery('dzieło: Kościół')).toBe('Kościół');
    expect(sectionQuery('Abschnitt: Amt')).toBe('Amt');
    expect(sectionQuery('Werkstatt')).toBeNull();
    expect(sectionQuery('Kennzeichen')).toBeNull();
  });

  it('finds a section by its heading after "work:", loads the tables of contents once and opens the section', async () => {
    const before = calls.toc;
    const items = await workItems('Werk: Kennzeichen');
    const section = items.find((i) => i.id === 'work-section-1-11');
    expect(section).toMatchObject({ label: 'Von den Kennzeichen der Kirche', hint: 'Abschnitt · Über die Kirche · DE' });
    expect(calls.toc - before).toBe(4);
    await workItems('work: Feindesliebe');
    expect(calls.toc - before).toBe(4);
    section!.run();
    expect(calls.open[0]).toEqual(['work', expect.objectContaining({ workId: 1, sectionId: 11 })]);
  });

  it('matches headings together with the work title, the heading words first', () => {
    const tocs = [{ work: work(1, 'Über die Kirche', 'de'), sections: [{ id: 11, parentId: null, ordinal: 1, level: 1, title: 'Vom Amt der Diener' }] }];
    expect(matchSections(tocs, 'Kirche Amt', 'de').map((h) => h.section.id)).toEqual([11]);
    expect(matchSections(tocs, 'Kirche', 'de')).toEqual([]);
  });
});

describe('dossiers', () => {
  it('finds a dossier by its question, in the UI language or another one', () => {
    const de = dossierItems('Ist Jesus der eine Gott', 'de');
    expect(de.length).toBeGreaterThan(0);
    expect(de[0]?.hint).toBe('Streitfrage');
    const en = dossierItems('only true God', 'en');
    expect(en.length).toBeGreaterThan(0);
    // An English question typed in a German UI still finds it, labelled in German.
    const cross = dossierItems('only true God', 'de');
    expect(cross[0]?.id).toBe(en[0]?.id);
    cross[0]!.run();
    expect(calls.open[0]?.[0]).toBe('dossier');
    expect(dossierItems('Jo', 'de')).toEqual([]);
  });
});

describe('topic paths', () => {
  it('finds curated paths by title and own paths by title', async () => {
    expect(curatedTopicItems('Trinity', 'en').map((i) => i.id)).toContain('topic-trinity');
    const items = await topicItems('Einheit Gottes');
    expect(items[0]).toMatchObject({ id: 'own-topic-7', hint: 'Eigener Themenpfad' });
    items[0]!.run();
    // `step: null`: the panel may be in the middle of another walk; the chosen path opens in its overview.
    expect(calls.open[0]).toEqual(['topics', { own: 7, pathId: null, step: null }]);
    curatedTopicItems('Trinity', 'en').find((i) => i.id === 'topic-trinity')!.run();
    expect(calls.open[1]).toEqual(['topics', { pathId: 'trinity', own: null, step: null }]);
  });
});

describe('reading plans', () => {
  it('reads the start prefix in every language', () => {
    expect(startQuery('start plan gospels')).toBe('gospels');
    expect(startQuery('Leseplan starten: Evangelien')).toBe('Evangelien');
    expect(startQuery('rozpocznij plan')).toBe('');
    expect(startQuery('Leseplan')).toBeNull();
  });

  it('matches a plan by its title in any language', () => {
    const one = PLANS[0]!;
    expect(matchPlans(PLANS, one.title.en, 'de').map((p) => p.id)).toContain(one.id);
    expect(matchPlans(PLANS, one.title.pl, 'de').map((p) => p.id)).toContain(one.id);
  });

  it('opens a plan by name and starts one with "start plan …" (a running plan is only opened)', async () => {
    const idle = PLANS.find((p) => p.id !== 'gospels-30')!;
    const found = await planItems(idle.title.de);
    expect(found[0]).toMatchObject({ id: `plan-${idle.id}`, hint: 'Leseplan' });
    const start = await planItems(`Leseplan starten ${idle.title.de}`);
    expect(start[0]?.label).toBe(`Leseplan starten: ${idle.title.de}`);
    start[0]!.run();
    await vi.waitFor(() => expect(calls.start.map(([id]) => id)).toEqual([idle.id]));
    expect(calls.open.at(-1)).toEqual(['plans', { planId: idle.id, builder: null }]);
    const running = PLANS.find((p) => p.id === 'gospels-30')!;
    const again = await planItems(`start plan ${running.title.en}`);
    expect(again[0]?.label).toBe(`Leseplan öffnen: ${running.title.de} (läuft)`);
  });

  it('resumes a paused plan instead of starting it again (which would clear its ticked days)', async () => {
    const paused = PLANS.find((p) => p.id !== 'gospels-30')!;
    calls.progress = [{ planId: paused.id, startDay: 1, active: false, completed: [1, 2, 3] }];
    skipPlanCache();
    const items = await planItems(`Leseplan starten ${paused.title.de}`);
    expect(items[0]?.label).toBe(`Leseplan fortsetzen: ${paused.title.de}`);
    items[0]!.run();
    await vi.waitFor(() => expect(calls.resume).toEqual([paused.id]));
    expect(calls.start).toEqual([]);
    expect(calls.open.at(-1)).toEqual(['plans', { planId: paused.id, builder: null }]);
  });

  it('never starts over a plan started meanwhile: the progress is read again before starting', async () => {
    const plan = PLANS.find((p) => p.id !== 'gospels-30')!;
    calls.progress = [];
    skipPlanCache();
    const items = await planItems(`start plan ${plan.title.en}`);
    expect(items[0]?.label).toBe(`Leseplan starten: ${plan.title.de}`);
    // Started in the plans panel (and days ticked) while the item was still on screen.
    calls.progress = [{ planId: plan.id, startDay: 1, active: true, completed: [1, 2] }];
    calls.start.length = 0;
    items[0]!.run();
    await vi.waitFor(() => expect(calls.open.at(-1)).toEqual(['plans', { planId: plan.id, builder: null }]));
    expect(calls.start).toEqual([]);
    expect(calls.resume).not.toContain(plan.id);
  });

  it('only opens plans while the progress is unknown, and asks again next time', async () => {
    const plan = PLANS.find((p) => p.id !== 'gospels-30')!;
    calls.progress = null;
    skipPlanCache();
    const items = await planItems(`start plan ${plan.title.en}`);
    expect(items[0]?.label).toBe(plan.title.de);
    items[0]!.run();
    expect(calls.start).toEqual([]);
    expect(calls.open.at(-1)).toEqual(['plans', { planId: plan.id, builder: null }]);
    // The failure is not kept: the next query sees the progress.
    calls.progress = [];
    expect((await planItems(`start plan ${plan.title.en}`))[0]?.label).toBe(`Leseplan starten: ${plan.title.de}`);
  });
});

describe('lazy sources', () => {
  it('loads the module on the first query that reaches it, and once', async () => {
    let loads = 0;
    const source = lazySource(async () => {
      loads += 1;
      return { default: (q: string) => [{ id: q, label: q, run: () => undefined }] };
    });
    expect(await source('x')).toEqual([]);
    expect(loads).toBe(0);
    expect((await source('ab')).map((i) => i.id)).toEqual(['ab']);
    await source('abc');
    expect(loads).toBe(1);
  });
});
