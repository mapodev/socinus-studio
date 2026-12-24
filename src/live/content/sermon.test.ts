// @vitest-environment happy-dom
/**
 * Package S4 in the Live Studio (docs/livestream/PLAN.md §13.5 acceptance 2–5, 8): the outline
 * follows the run and pages at the 8th point, the recap lists the passages read, a dossier's
 * excerpt comes through the guard when taken (never ahead) under its attribution, and the linked
 * run follows the workspace without oscillating, taking only with "Auto take".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveBridgeState, LiveDossier, LiveSettings } from '../../ipc/api';
import type { PrompterBlock } from '../../panels/prompter/model';
import { videoSettings } from '../encode';
import { defaultShow, type RunItem, type RunOutline } from '../scene/model';
import { createLiveStore, type LiveStore } from '../store';

vi.mock('../../ipc/api', async (original) => ({
  ...(await original<typeof import('../../ipc/api')>()),
  api: {
    listVersions: async () => (await import('../sources/bibleFakes')).EDITIONS,
    getChapter: async (version: string, book: number, chapter: number) => (await import('../sources/bibleFakes')).fakeChapter(version, book, chapter),
  },
}));

const { BibleLayers, runSheetOf, withRunSheet } = await import('../sources/bible');
const { cardDefOf, contentStateOf } = await import('./cards');
const { outlineActive, outlinePages, recapPages, OUTLINE_PAGE } = await import('./cards/outline');
await import('./cards/dossier');
await import('./cards/point');
const { startContent } = await import('./run');
const { dossierCache, quoteCache } = await import('./quotes');
const { followCue, followPrefs, setAutoTake, startFollow } = await import('./follow');
const { liveCueIndex } = await import('./from/ids');
const { runCueMessage, useRun } = await import('../../panels/prompter/run');

const settings: LiveSettings = {
  config: { destinations: [], video: '720p30' },
  keys: [],
  presets: [],
  platform: { supported: true, reason: null, os: 'macos', version: '15.0' },
  movedKeys: [],
};

/** Stands for the protected answer of a dossier: shown on air, never kept anywhere else. */
const SECRET = 'PROTECTED-DOSSIER-ANSWER Das Wort war bei Gott.';
const DOSSIER: LiveDossier = { id: 'joh-1-1', lang: 'de', label: 'Joh 1,1', title: 'Das Wort im Anfang', question: 'Ist das Wort Gott selbst?', canonFrom: 43_001_001, canonTo: 43_001_001, excerpt: SECRET, truncated: true };

const doc = 'sermon:4';
const g = (cueId: string, title = 'Predigt') => ({ docId: doc, cueId, title, plannedS: null });
const points = Array.from({ length: 9 }, (_, i) => `${i + 1}. Punkt ${i + 1}`);
const ENTRIES: RunItem[] = [
  { id: 'outline', kind: 'outline', title: 'Predigt', points, active: null, group: g('outline') },
  ...points.flatMap((_, i): RunItem[] => [
    { id: `p${i}`, kind: 'point', number: `${i + 1}.`, title: `Punkt ${i + 1}`, sub: '', group: g(`c${i}`), ...(i === 0 ? { notes: 'Langsam.' } : {}) },
    { id: `v${i}`, kind: 'verse', ranges: [[43_003_016 + i, 43_003_016 + i]], edition: 'LUT1912', group: g(`c${i}`) },
  ]),
  { id: 'dossier', kind: 'dossier', dossierId: 'joh-1-1', title: 'Das Wort im Anfang', question: 'Ist das Wort Gott selbst?', reference: 'Joh 1,1', group: g('c8') },
  { id: 'recap', kind: 'outline', title: 'Predigt', points, active: null, group: g('recap') },
];

describe('outline and recap pages', () => {
  const outline = ENTRIES[0] as RunOutline;
  const t = (k: string, v?: Record<string, string | number>) => (v ? `${k}:${Object.values(v).join(',')}` : k);
  const run = (position: string | null, aired: string[] = []) => ({ list: ENTRIES, position, aired: new Set(aired) });

  it('marks the point the run is at, and shows the second page from the 8th point on', () => {
    expect(outlineActive(outline, run(null))).toBeNull();
    expect(outlineActive(outline, run('v2'))).toBe(2);
    const [first] = outlinePages(outline, run('p1'), t);
    expect(first!.items).toHaveLength(OUTLINE_PAGE);
    expect(first!.items.map((i) => i.state).slice(0, 4)).toEqual(['done', 'active', 'next', 'todo']);
    expect(first!.foot).toBe('1/2');
    const [second] = outlinePages(outline, run('v7'), t);
    expect(second!.items.map((i) => i.text)).toEqual(['8. Punkt 8', '9. Punkt 9']);
    expect(second!.items.map((i) => i.state)).toEqual(['active', 'next']);
    expect(second!.foot).toBe('2/2');
    // On the last point of page 1, the next point is on page 2: hinted in the foot.
    expect(outlinePages(outline, run('p6'), t)[0]!.foot).toBe('live.content.outlineNext:8. Punkt 8 · 1/2');
  });

  it('finds the point after the operator reordered the run sheet', () => {
    const reordered = [...ENTRIES];
    const [moved] = reordered.splice(reordered.findIndex((e) => e.id === 'p5'), 1);
    reordered.splice(1, 0, moved!);
    // p5 now stands first; at p1 the nearest point before the position is p1 itself.
    expect(outlineActive(outline, { list: reordered, position: 'v1', aired: new Set() })).toBe(1);
    expect(outlineActive(outline, { list: reordered, position: 'p5', aired: new Set() })).toBe(5);
  });

  it('puts many passages read on pages of their own', () => {
    const recap = ENTRIES.at(-1) as RunOutline;
    const pages = recapPages(recap, run('recap', points.map((_, i) => `v${i}`)), t, 'de');
    expect(pages).toHaveLength(3);
    expect(pages[2]).toMatchObject({ items: [], heading: 'live.content.read', foot: '3/3' });
    expect(pages[2]!.passages.split(' · ')).toHaveLength(9);
    // Drawn without points, the passages still fit.
    expect(cardDefOf('outline')!.draw).toBeTypeOf('function');
  });

  it('keeps an outline without a document at its own active point', () => {
    const own = { ...outline, group: undefined, active: 3 };
    expect(outlinePages(own, run('v7'), t)[0]!.items[3]!.state).toBe('active');
  });

  it('lists all points and the passages that went on air, in run-sheet order, each once', () => {
    const recap = ENTRIES.at(-1) as RunOutline;
    const pages = recapPages(recap, run('recap', ['v3', 'v0', 'p1', 'v3']), t, 'de');
    expect(pages).toHaveLength(2);
    expect(pages.flatMap((p) => p.items.map((i) => i.text))).toEqual(points);
    expect(pages[0]!.passages).toBe('');
    expect(pages[1]!.heading).toBe('live.content.read');
    expect(pages[1]!.passages).toBe('Joh 3,16 · Joh 3,19');
    expect(pages[0]!.kicker).toBe('live.content.recap · Predigt');
  });
});

let live: LiveStore;
let bible: InstanceType<typeof BibleLayers>;
let said: string[];
let charged: number;
let refuse: boolean;
let content: ReturnType<typeof startContent>;

beforeEach(async () => {
  live = createLiveStore(settings);
  const show = defaultShow(videoSettings('720p30'), videoSettings('720p30', 'portrait'));
  live.setState({ show: withRunSheet(show, ENTRIES), showFile: { id: 'show-1', name: 'Show' } });
  said = [];
  const store = new Map<string, string>();
  bible = new BibleLayers(live, { say: (k) => void (k && said.push(k)), fail: (e) => void said.push(`fail:${String(e)}`) }, { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) } as Storage);
  bible.register();
  await bible.loadEditions();
  charged = 0;
  refuse = false;
  const fetchDossier = async (): Promise<LiveDossier> => {
    if (refuse) throw new Error('guard: limit');
    charged++;
    return DOSSIER;
  };
  const quotes = quoteCache(async () => {
    throw new Error('no quotes here');
  });
  content = startContent(live, { say: (k) => void said.push(k), fail: (e) => void said.push(`fail:${String(e)}`), t: (k) => k, uiLang: () => 'de' }, { quotes, dossiers: dossierCache(fetchDossier) });
});

afterEach(() => {
  content.dispose();
  bible.dispose();
});

const card = () => contentStateOf(live).getState().card;

describe('dossier on air', () => {
  it('charges the guard when taken, never ahead, once per window session, under its attribution', async () => {
    await bible.goRun('v8');
    // The dossier is next: nothing was fetched ahead.
    expect(content.nextId()).toBe('dossier');
    expect(charged).toBe(0);
    expect(await content.takeNext()).toBe(true);
    expect(charged).toBe(1);
    const pages = card()!.pages as { kicker: string; main: string; foot: string }[];
    expect(pages[0]).toMatchObject({ kicker: 'live.content.dossierBy: Das Wort im Anfang', main: 'Ist das Wort Gott selbst?', foot: 'Joh 1,1' });
    expect(pages.every((p) => p.kicker === pages[0]!.kicker)).toBe(true);
    expect(pages.slice(1).map((p) => p.main).join(' ')).toContain('PROTECTED-DOSSIER-ANSWER');
    expect(pages.at(-1)!.main.endsWith('…')).toBe(true);
    expect(cardDefOf('dossier')!.protected).toBe(true);
    await bible.goRun('v0');
    await bible.goRun('dossier');
    expect(charged).toBe(1);
    // Nothing of the answer is in the saved show.
    expect(JSON.stringify(live.getState().show)).not.toContain('PROTECTED');
  });

  it('puts nothing on air when the guard refuses, and asks again next time', async () => {
    refuse = true;
    expect(await bible.goRun('dossier')).toBe(false);
    expect(card()).toBeNull();
    expect(said.some((s) => s.includes('guard: limit'))).toBe(true);
    refuse = false;
    expect(await bible.goRun('dossier')).toBe(true);
    expect(charged).toBe(1);
  });
});

describe('outline on air', () => {
  it('is built when taken, from where the run is, and leaves the position there', async () => {
    await bible.goRun('p7');
    await bible.goRun('outline');
    const [page] = card()!.pages as { items: { text: string; state: string }[] }[];
    expect(page!.items[0]).toEqual({ text: '8. Punkt 8', state: 'active' });
    // "Next" goes on with the sermon, and a second take still knows the point.
    expect(bible.state.getState().runItem).toBe('p7');
    expect(content.nextId()).toBe('v7');
    await bible.goRun('outline');
    expect((card()!.pages[0] as { items: { state: string }[] }).items[0]!.state).toBe('active');
    await content.next();
    expect(bible.state.getState().runItem).toBe('v7');
  });

  it('moves the position to an outline at the top when nothing comes before it', async () => {
    await bible.goRun('outline');
    expect(bible.state.getState().runItem).toBe('outline');
    expect(content.nextId()).toBe('p0');
  });
});

describe('linked run', () => {
  const prefs = (auto = false) => {
    const m = new Map<string, string>();
    const p = followPrefs({ getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) });
    if (auto) setAutoTake(p, doc, true);
    return p;
  };
  const cue = (cueId: string) => ({ label: '', docId: doc, cueId });
  const cued = () => contentStateOf(live).getState().cued;

  it('makes the cue next without taking it, and changes nothing for a group already there', async () => {
    const p = prefs();
    expect(await followCue(live, content, p.getState(), cue('c2'))).toBe('cued');
    expect(content.nextId()).toBe('p2');
    expect(card()).toBeNull();
    await bible.goRun('v2');
    expect(await followCue(live, content, p.getState(), cue('c2'))).toBe('there');
    expect(await followCue(live, content, p.getState(), { label: '', docId: 'sermon:9', cueId: 'c2' })).toBe('none');
    // From another window: anything but strings is ignored.
    expect(await followCue(live, content, p.getState(), { label: '', docId: 4, cueId: ['c2'] } as never)).toBe('none');
    p.setState({ follow: false });
    expect(await followCue(live, content, p.getState(), cue('c5'))).toBe('off');
  });

  it('drops a cue left from a move the preacher took back', async () => {
    const p = prefs();
    await bible.goRun('p2');
    await followCue(live, content, p.getState(), cue('c3'));
    expect(cued()).toBe('p3');
    expect(await followCue(live, content, p.getState(), cue('c2'))).toBe('there');
    expect(cued()).toBeNull();
    // Take goes on from the position, not to the abandoned cue.
    await content.takeNext();
    expect(bible.state.getState().runItem).toBe('v2');
  });

  it('20 alternating moves from both sides end in the same place, with no echo; with auto take off nothing goes on air by itself', async () => {
    const p = prefs();
    const blocks: PrompterBlock[] = points.map((_, i) => ({ cueId: `c${i}`, kind: 'point', title: `c${i}`, plannedS: 60, main: false, paragraphs: [] }));
    useRun.getState().load(4, 'Predigt', blocks);
    const sent: unknown[] = [];
    let lastOnAir: string | null = null;
    const workspaceMove = async (i: number) => {
      const before = useRun.getState();
      useRun.getState().goToCue(i, 'key');
      const m = runCueMessage(useRun.getState(), before, 'de');
      if (m?.link) {
        sent.push(m.link);
        await followCue(live, content, p.getState(), { label: m.label, ...m.link });
      }
    };
    const liveTake = async () => {
      expect(await content.takeNext()).toBe(true);
      // The bridge state reaches the workspace; its prompter follows a change of the cue on air.
      const onAir = content.onAirId();
      const state = { onAir, entries: runSheetOf(live.getState().show).map((e) => ({ id: e.id, kind: e.kind, label: e.id, group: e.group ?? null })) } as unknown as LiveBridgeState;
      const i = liveCueIndex(state, doc, blocks);
      const key = i == null ? null : blocks[i]!.cueId;
      if (key !== lastOnAir && i != null && i !== useRun.getState().current) {
        const before = useRun.getState();
        useRun.getState().goToCue(i, 'live');
        // Not sent back.
        expect(runCueMessage(useRun.getState(), before, 'de')).toBeNull();
      }
      lastOnAir = key;
    };
    for (let k = 0; k < 10; k++) {
      const onAirBefore = content.onAirId();
      // Forward through the nine points, then the preacher goes back twice.
      await workspaceMove(useRun.getState().current + (k < 8 ? 1 : -1));
      // A prompter move alone never changes what is on air.
      expect(content.onAirId()).toBe(onAirBefore);
      await liveTake();
    }
    // Both sides are on the same cue, and each workspace move was sent once.
    const onAir = runSheetOf(live.getState().show).find((e) => e.id === content.onAirId())!;
    expect(onAir.group?.cueId).toBe(blocks[useRun.getState().current]!.cueId);
    expect(sent).toHaveLength(10);
  });

  it('does not link manual scrolling, and sends the log label when the clock starts after a move from Live', () => {
    const blocks: PrompterBlock[] = ['c0', 'c1', 'c2'].map((cueId) => ({ cueId, kind: 'point', title: cueId, plannedS: 60, main: false, paragraphs: [] }));
    useRun.getState().load(4, 'Predigt', blocks);
    let before = useRun.getState();
    useRun.getState().goToCue(1, 'scroll');
    expect(runCueMessage(useRun.getState(), before, 'de')).toBeNull();
    before = useRun.getState();
    useRun.getState().goToCue(2, 'live');
    expect(runCueMessage(useRun.getState(), before, 'de')).toBeNull();
    before = useRun.getState();
    useRun.getState().start();
    expect(runCueMessage(useRun.getState(), before, 'de')).toEqual({ label: expect.stringContaining('c2') });
    before = useRun.getState();
    useRun.getState().goToCue(0, 'key');
    expect(runCueMessage(useRun.getState(), before, 'de')).toEqual({ label: expect.stringContaining('c0'), link: { docId: doc, cueId: 'c0' } });
  });

  it('takes with auto take, once per cue, and only the latest of a quick run of cues', async () => {
    const p = prefs(true);
    // A cue of this sermon left from before (Live Studio side) is dropped by the auto take.
    content.cue('p1');
    expect(await followCue(live, content, p.getState(), cue('c3'))).toBe('taken');
    expect(bible.state.getState().runItem).toBe('p3');
    expect(cued()).toBeNull();
    expect(content.nextId()).toBe('v3');
    expect(await followCue(live, content, p.getState(), cue('c3'))).toBe('there');
    let handler: ((c: { label: string; docId?: string; cueId?: string }) => void) | null = null;
    const unlisten = vi.fn();
    const taken: string[] = [];
    const unsubscribe = contentStateOf(live).subscribe((st) => st.card && taken.push(st.card.entryId));
    const stop = startFollow(live, content, {
      listen: async (h) => {
        handler = h;
        return unlisten;
      },
      prefs: p,
      fail: (e) => said.push(String(e)),
    });
    await Promise.resolve();
    handler!(cue('c4'));
    handler!(cue('c5'));
    handler!(cue('c6'));
    await vi.waitFor(() => expect(bible.state.getState().runItem).toBe('p6'));
    // c4 went first (nothing was running); c5 was replaced by c6 while it ran.
    expect([...new Set(taken)]).toEqual(['p4', 'p6']);
    stop();
    unsubscribe();
    expect(unlisten).toHaveBeenCalled();
    handler!(cue('c7'));
    await new Promise((r) => setTimeout(r, 10));
    expect(bible.state.getState().runItem).toBe('p6');
  });
});

describe('dossier cache', () => {
  it('asks once per dossier and language, forgets a refusal and the oldest grant', async () => {
    let n = 0;
    let fail = false;
    const cache = dossierCache(async (id, lang) => {
      n++;
      if (fail) throw new Error('refused');
      return { ...DOSSIER, id, lang };
    }, 2);
    await cache.get('a', 'de');
    await cache.get('a', 'de');
    await cache.get('a', 'pl');
    expect(n).toBe(2);
    fail = true;
    await expect(cache.get('b', 'de')).rejects.toThrow('refused');
    fail = false;
    await cache.get('b', 'de');
    expect(n).toBe(4);
    // Size 2: 'a|de' was the oldest and is asked for again.
    await cache.get('a', 'de');
    expect(n).toBe(5);
  });
});
