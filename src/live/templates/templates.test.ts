/**
 * Templates of the Live Studio (package N): every scene template laid out for 16:9 and 9:16 with
 * its text inside the safe area (title-safe, and clear of what the vertical-video apps cover),
 * added as an editable copy (new ids, shared cameras/verse/windows), show templates with their
 * formats, encoder settings, destinations and scenes, and the user's own templates.
 */
import { describe, expect, it } from 'vitest';
import type { LiveConfig } from '../../ipc/api';
import { translate } from '../../app/i18n';
import { checkShow, defaultShow, studioOf, type LiveShow, type TextSource } from '../scene/model';
import { videoSettings } from '../encode';
import { frameOf, insideSafe } from './frame';
import { addOwnScene, loadOwn, MAX_OWN, ownSceneOf, ownShowOf, OWN_KEY, saveOwn, withOwn, withoutOwn } from './own';
import { addSceneTemplate, SCENE_TEMPLATES, sceneTemplate, screenRole } from './scenes';
import { buildShowTemplate, planDestinations, SHOW_TEMPLATES, showTemplate, templateFormats } from './shows';

const t = (key: string, vars?: Record<string, string | number>) => translate('en', key, vars);

function counter() {
  let n = 0;
  return () => `id-${++n}`;
}

/** A show with 16:9 1920×1080 and 9:16 1080×1920 (both laid out) and its camera. */
function show(): LiveShow {
  return defaultShow(videoSettings('1080p30'), videoSettings('1080p30', 'portrait'));
}

function texts(s: LiveShow, sceneId: string) {
  const scene = s.scenes.find((x) => x.id === sceneId)!;
  return scene.items.flatMap((item) => {
    const source = s.sources.find((x) => x.id === item.sourceId);
    return source?.kind === 'text' ? [{ item, source }] : [];
  });
}

describe('scene templates', () => {
  it('has a name and description in every language', () => {
    for (const tpl of SCENE_TEMPLATES) {
      for (const lang of ['de', 'en', 'pl'] as const) {
        for (const key of [`live.templates.scene.${tpl.id}`, `live.templates.scene.${tpl.id}.desc`]) expect(translate(lang, key), `${lang} ${key}`).not.toBe(key);
      }
    }
  });

  it.each(SCENE_TEMPLATES.map((s) => [s.id]))('%s: a valid scene laid out in both formats, text inside the safe area', (id) => {
    const tpl = sceneTemplate(id)!;
    const before = show();
    const added = addSceneTemplate(before, tpl, t, { makeId: counter() })!;
    const checked = checkShow(added.show);
    expect(checked.ok && checked.repairs).toEqual([]);
    const scene = added.show.scenes.at(-1)!;
    expect(scene.id).toBe(added.sceneId);
    expect(scene.name).toBe(t(`live.templates.scene.${id}`));
    expect(added.show.programSceneId).toBe(before.programSceneId);
    for (const item of scene.items) expect(Object.keys(item.layouts).sort()).toEqual(['landscape', 'portrait']);
    for (const f of added.show.formats) {
      // Default zones in 9:16 (all apps) and the zones of a TikTok destination.
      for (const frame of [frameOf(f), frameOf(f, [{ preset: 'tiktok', output: f.id }])]) {
        for (const { item, source } of texts(added.show, scene.id)) {
          const l = item.layouts[f.id]!;
          expect(insideSafe(frame, l), `${id} ${f.id} “${source.text}” ${JSON.stringify(l)}`).toBe(true);
          // Room for its lines (at least one line of its size).
          expect(l.h * f.base.h).toBeGreaterThanOrEqual(source.size * 1.25);
        }
      }
      for (const item of scene.items) {
        const l = item.layouts[f.id]!;
        expect(l.x >= 0 && l.y >= 0 && l.x + l.w <= 1 + 1e-9 && l.y + l.h <= 1 + 1e-9, `${id} ${f.id}`).toBe(true);
      }
    }
  });

  it('adds editable copies: new ids each time, the camera, verse layers and windows shared', () => {
    let s = show();
    const make = counter();
    const a = addSceneTemplate(s, sceneTemplate('sermon')!, t, { makeId: make })!;
    s = a.show;
    const b = addSceneTemplate(s, sceneTemplate('sermon')!, t, { makeId: make })!;
    s = b.show;
    expect(a.sceneId).not.toBe(b.sceneId);
    const [sa, sb] = [s.scenes.find((x) => x.id === a.sceneId)!, s.scenes.find((x) => x.id === b.sceneId)!];
    expect(new Set([...sa.items, ...sb.items].map((i) => i.id)).size).toBe(sa.items.length + sb.items.length);
    // One camera (the show's own) and one verse lower third (the show's own) for both.
    expect(s.sources.filter((x) => x.kind === 'camera').map((x) => x.id)).toEqual(['camera-1']);
    expect(s.sources.filter((x) => x.kind === 'verse').map((x) => x.id)).toEqual(['verse-1']);
    // Their titles are their own: editing one leaves the other.
    expect(texts(s, a.sceneId)[0]!.source.id).not.toBe(texts(s, b.sceneId)[0]!.source.id);
    // An interview adds a second camera once; the chat window is found again by its role.
    s = addSceneTemplate(s, sceneTemplate('interview')!, t, { makeId: make })!.show;
    s = addSceneTemplate(s, sceneTemplate('interview')!, t, { makeId: make })!.show;
    expect(s.sources.filter((x) => x.kind === 'camera')).toHaveLength(2);
    s = addSceneTemplate(s, sceneTemplate('just-chatting')!, t, { makeId: make })!.show;
    s = addSceneTemplate(s, sceneTemplate('just-chatting')!, t, { makeId: make })!.show;
    s = addSceneTemplate(s, sceneTemplate('screen-camera')!, t, { makeId: make })!.show;
    const screens = s.sources.filter((x) => x.kind === 'screen');
    expect(screens.map((x) => screenRole(x.id)).sort()).toEqual(['chat', 'screen']);
    expect(screens.find((x) => screenRole(x.id) === 'chat')).toMatchObject({ name: 'Chat', surface: 'window' });
  });

  it('a "be right back" scene becomes the panic scene only when there is none', () => {
    const a = addSceneTemplate(show(), sceneTemplate('brb')!, t, { makeId: counter() })!;
    expect(studioOf(a.show).panicSceneId).toBe(a.sceneId);
    const b = addSceneTemplate(a.show, sceneTemplate('brb')!, t, { makeId: counter() })!;
    expect(studioOf(b.show).panicSceneId).toBe(a.sceneId);
  });

  it('the starting-soon countdown runs five minutes from going on air', () => {
    const a = addSceneTemplate(show(), sceneTemplate('starting-soon')!, t)!;
    const cd = texts(a.show, a.sceneId).map((x) => x.source as TextSource).find((x) => x.countdown);
    expect(cd).toMatchObject({ text: '{time}', countdown: { mode: 'duration', seconds: 300 } });
  });

  it('refuses when the show is full', () => {
    const s = show();
    const full = { ...s, scenes: Array.from({ length: 100 }, (_, i) => ({ id: `s${i}`, name: '', items: [] })) };
    expect(addSceneTemplate(full, sceneTemplate('brb')!, t)).toBeNull();
  });
});

describe('show templates', () => {
  it.each(SHOW_TEMPLATES.map((s) => [s.id]))('%s: valid, with its formats, scenes and opening scene', (id) => {
    const tpl = showTemplate(id)!;
    for (const lang of ['de', 'en', 'pl'] as const) expect(translate(lang, `live.templates.show.${id}`)).not.toBe(`live.templates.show.${id}`);
    const s = buildShowTemplate(tpl, t, counter());
    const checked = checkShow(s);
    expect(checked.ok && checked.repairs).toEqual([]);
    expect(s.formats.filter((f) => f.active).map((f) => f.id)).toEqual(tpl.formats);
    expect(s.scenes.map((x) => x.name)).toEqual(tpl.scenes.map((x) => t(`live.templates.scene.${x}`)));
    expect(s.scenes.find((x) => x.id === s.programSceneId)?.name).toBe(t(`live.templates.scene.${tpl.program}`));
    const studio = studioOf(s);
    expect(s.scenes.find((x) => x.id === studio.panicSceneId)?.name).toBe(t('live.templates.scene.brb'));
    expect(studio.transition).toEqual(tpl.transition);
    expect(studio.on).toBe(false);
    // Text inside the safe area of the platforms routed to each format.
    const dests = tpl.destinations.map((d) => ({ preset: d.preset, output: d.output }));
    for (const scene of s.scenes) {
      for (const f of s.formats) {
        for (const { item } of texts(s, scene.id)) expect(insideSafe(frameOf(f, dests), item.layouts[f.id]!), `${scene.name} ${f.id}`).toBe(true);
      }
    }
  });

  it('takes the platforms’ recommended encoder settings', () => {
    const [yl] = templateFormats(showTemplate('youtube')!);
    expect(yl).toMatchObject({ id: 'landscape', output: { w: 1920, h: 1080 }, fps: 30, active: true });
    const [tl] = templateFormats(showTemplate('twitch')!);
    expect(tl).toMatchObject({ output: { w: 1920, h: 1080 }, fps: 60, videoKbps: 6000 });
    const [, tp] = templateFormats(showTemplate('youtube-tiktok')!);
    expect(tp).toMatchObject({ id: 'portrait', output: { w: 1080, h: 1920 }, fps: 30, videoKbps: 4000, active: true });
    // Portrait for three apps: within the limits of every one of them (Instagram: at most 6 Mbit/s).
    const [pl, pp] = templateFormats(showTemplate('portrait')!);
    expect(pl!.active).toBe(false);
    expect(pp!.active && pp!.videoKbps <= 6000).toBe(true);
  });

  it('a service counts down to 10:00', () => {
    const s = buildShowTemplate(showTemplate('service')!, t, counter());
    const cd = s.sources.filter((x): x is TextSource => x.kind === 'text' && !!x.countdown);
    expect(cd.map((x) => x.countdown)).toEqual([{ mode: 'until', seconds: 300, at: '10:00' }]);
  });

  it('plans the destinations: adds missing platforms without keys, uses and routes existing ones', () => {
    const config: LiveConfig = {
      destinations: [
        { id: 'youtube', name: 'Main', preset: 'youtube', server: 'rtmps://a.rtmps.youtube.com/live2', output: 'portrait', enabled: true },
        { id: 'custom', name: 'Backup', preset: 'custom', server: 'rtmp://127.0.0.1/live', output: 'landscape', enabled: false },
      ],
      video: '1080p30',
    };
    const tpl = showTemplate('youtube-tiktok')!;
    const plan = planDestinations(tpl, config, templateFormats(tpl));
    expect(plan.added).toEqual(['tiktok']);
    expect(plan.rerouted).toEqual(['youtube']);
    expect(plan.config.destinations.map((d) => [d.id, d.preset, d.output, d.enabled])).toEqual([
      ['youtube', 'youtube', 'landscape', true],
      ['custom', 'custom', 'landscape', false],
      ['tiktok', 'tiktok', 'portrait', true],
    ]);
    // Again: nothing more to do.
    const again = planDestinations(tpl, plan.config, templateFormats(tpl));
    expect(again.added).toEqual([]);
    expect(again.rerouted).toEqual([]);
    // No room: nothing added.
    const full = { ...config, destinations: Array.from({ length: 16 }, (_, i) => ({ ...config.destinations[1]!, id: `c${i}` })) };
    expect(planDestinations(tpl, full, templateFormats(tpl)).config.destinations).toHaveLength(16);
  });
});

describe('own templates', () => {
  function storage() {
    const m = new Map<string, string>();
    return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  }

  it('saves a scene and adds it again as a copy: cameras and verse shared, layouts by orientation', () => {
    const make = counter();
    const base = addSceneTemplate(show(), sceneTemplate('bible-study')!, t, { makeId: make })!;
    const own = ownSceneOf(base.show, base.sceneId, 'My study', 1000, make)!;
    expect(own.sources.map((x) => x.kind).sort()).toEqual(['camera', 'colour', 'verse']);
    const st = storage();
    expect(saveOwn(st, withOwn({ scenes: [], shows: [] }, 'scenes', own))).toBe(true);
    const loaded = loadOwn(st);
    expect(loaded.scenes).toHaveLength(1);
    expect(loaded.scenes[0]!.name).toBe('My study');
    // Another show whose 9:16 format has another id and size: the portrait layout goes there.
    const other: LiveShow = { ...show(), formats: [show().formats[0]!, { ...show().formats[1]!, id: 'tall', base: { w: 720, h: 1280 } }] };
    const added = addOwnScene(other, loaded.scenes[0]!, make)!;
    const scene = added.show.scenes.at(-1)!;
    expect(scene.name).toBe('My study');
    const camera = scene.items.find((i) => added.show.sources.find((x) => x.id === i.sourceId)?.kind === 'camera')!;
    expect(camera.sourceId).toBe('camera-1');
    const original = base.show.scenes.at(-1)!.items.find((i) => i.sourceId === 'camera-1')!;
    expect(camera.layouts.tall).toEqual(original.layouts.portrait);
    expect(camera.layouts.landscape).toEqual(original.layouts.landscape);
    expect(added.show.sources.filter((x) => x.kind === 'verse' && x.layout === 'fullScreen')).toHaveLength(1);
    expect(added.show.sources.filter((x) => x.kind === 'colour')).toHaveLength(1);
    expect(checkShow(added.show).ok).toBe(true);
  });

  it('saves a show without its run sheet; replaces by name; removes; drops broken entries', () => {
    const s = { ...buildShowTemplate(showTemplate('twitch')!, t, counter()), runSheet: [{ id: 'r1', kind: 'point' as const, number: '1', title: 'One', sub: '' }] } as LiveShow;
    let own = withOwn({ scenes: [], shows: [] }, 'shows', ownShowOf(s, 'Gaming night', 1, () => 'a'));
    own = withOwn(own, 'shows', ownShowOf(s, 'Gaming night', 2, () => 'b'));
    expect(own.shows.map((x) => x.id)).toEqual(['b']);
    expect(own.shows[0]!.show.runSheet).toBeUndefined();
    const st = storage();
    saveOwn(st, own);
    const raw = JSON.parse(st.m.get(OWN_KEY)!);
    raw.shows.push({ id: 'x', name: 'broken', show: { schema: 99 } }, 'nonsense');
    raw.scenes.push({ id: 'y', scene: 'no' });
    st.m.set(OWN_KEY, JSON.stringify(raw));
    const loaded = loadOwn(st);
    expect(loaded.shows.map((x) => x.name)).toEqual(['Gaming night']);
    expect(loaded.scenes).toEqual([]);
    expect(withoutOwn(loaded, 'shows', 'b').shows).toEqual([]);
    st.m.set(OWN_KEY, '{oops');
    expect(loadOwn(st)).toEqual({ scenes: [], shows: [] });
    // At most MAX_OWN of a kind; too large is refused.
    let many = { scenes: [], shows: [] } as ReturnType<typeof loadOwn>;
    for (let i = 0; i < MAX_OWN + 3; i++) many = withOwn(many, 'shows', ownShowOf(s, `S${i}`, i, () => `s${i}`));
    expect(many.shows).toHaveLength(MAX_OWN);
    const huge = withOwn({ scenes: [], shows: [] }, 'shows', ownShowOf({ ...s, sources: s.sources.map((x) => (x.kind === 'text' ? { ...x, text: 'x'.repeat(2000) } : x)) }, 'Huge', 1, () => 'h'));
    const big = { ...huge, shows: Array.from({ length: MAX_OWN }, (_, i) => ({ ...huge.shows[0]!, id: `h${i}`, name: `H${i}`, show: { ...huge.shows[0]!.show, sources: Array.from({ length: 200 }, (_, k) => ({ id: `t${k}`, kind: 'text', name: '', text: 'y'.repeat(2000) }) as never) } })) };
    expect(saveOwn(storage(), big)).toBe(false);
  });
});
